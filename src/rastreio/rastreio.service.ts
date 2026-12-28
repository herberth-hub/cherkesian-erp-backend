import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ArquivosService } from '../arquivos/arquivos.service';
import { OpsService } from '../ops/ops.service';
import { rotulosLotes } from '../ops/etiqueta-composicao';
import { conferirRastreio } from './rastreio.util';
import { paginaNaoEncontrada, paginaRastreio } from './pagina';

const norm = (s: string | null | undefined) =>
  String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

@Injectable()
export class RastreioService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly arquivos: ArquivosService,
    private readonly ops: OpsService,
  ) {}

  /** HTML da página pública da peça. `null` = link inválido (o controller responde 404). */
  async pagina(opIdTxt: string, tamTxt: string, assinatura: string): Promise<{ status: number; html: string }> {
    const ok = conferirRastreio(opIdTxt, tamTxt, assinatura);
    if (!ok) return { status: 404, html: paginaNaoEncontrada() };
    const op = await this.prisma.oP.findUnique({
      where: { id: ok.opId },
      select: { id: true, empresaId: true, cor: true, produtoId: true, pedido: { select: { empresaId: true } } },
    });
    const empresaId = op?.empresaId ?? op?.pedido?.empresaId;
    if (!op || !empresaId) return { status: 404, html: paginaNaoEncontrada() };
    const e = await this.ops.etiquetaComposicao(op.id, empresaId);
    const linha = e.linhas.find((l) => norm(l.tamanho) === norm(ok.tamanho));
    if (!linha) return { status: 404, html: paginaNaoEncontrada() };

    // Foto: o mockup da COR da OP; sem ele, a foto do modelo.
    let foto: string | null = null;
    if (op.produtoId) {
      const cores = await this.prisma.produtoCor.findMany({ where: { produtoId: op.produtoId }, select: { nome: true, mockupFrente: true } });
      const daCor = cores.find((c) => norm(c.nome) === norm(op.cor) && c.mockupFrente)?.mockupFrente;
      const modelo = daCor ? null : (await this.prisma.produto.findUnique({ where: { id: op.produtoId }, select: { fotoModelo: true } }))?.fotoModelo;
      foto = await this.arquivos.dataUri(daCor ?? modelo ?? null).catch(() => null);
    }

    return {
      status: 200,
      html: paginaRastreio({
        fabricante: { nome: e.fabricante.nome, cnpj: e.fabricante.cnpj, telefone: e.fabricante.telefone },
        op: e.op,
        tamanho: linha.rotulo,
        cor: op.cor,
        produto: e.produto,
        foto,
        conservacao: e.conservacao?.codigos ?? null,
        lotes: rotulosLotes(e.lotes),
        fabricadaEm: linha.impressaEm ?? null,
      }),
    };
  }
}
