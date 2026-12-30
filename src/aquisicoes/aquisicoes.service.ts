import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export type EtapaAquisicao = { texto: string; feito: boolean };

export type DadosAquisicao = {
  ano?: number;
  titulo?: string;
  categoria?: string;
  modalidade?: string;
  valor?: number | null;
  entrada?: number | null;
  prazo?: string | null;
  dataAlvo?: string | null;
  status?: string;
  detalhes?: string | null;
  etapas?: EtapaAquisicao[] | null;
  dependeDeId?: number | null;
};

export const CATEGORIAS = ['veiculo', 'imovel', 'maquina', 'obra', 'outro'] as const;
export const MODALIDADES = ['consorcio', 'a_vista', 'financiamento', 'estudo'] as const;
export const STATUS = ['planejado', 'em_andamento', 'adquirido', 'adiado', 'cancelado'] as const;

/**
 * Quanto o plano tira do CAIXA da empresa. Consórcio: o lance (as parcelas
 * dependem da administradora e entram quando a carta for contratada). Estudo:
 * nada ainda. Os demais: o valor do bem. Nulo = não cotado — fica de fora do
 * total e a tela avisa, em vez de somar um número inventado.
 */
export function desembolsoPrevisto(p: { modalidade: string; valor: Prisma.Decimal | number | null; entrada: Prisma.Decimal | number | null }): number | null {
  if (p.modalidade === 'estudo') return null;
  const v = p.modalidade === 'consorcio' ? p.entrada : p.valor;
  return v == null ? null : Number(v);
}

@Injectable()
export class AquisicoesService {
  constructor(private readonly prisma: PrismaService) {}

  async listar(empresaId: number, ano: number) {
    const planos = await this.prisma.planoAquisicao.findMany({
      where: { empresaId, ano },
      orderBy: [{ dataAlvo: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
    });
    const lista = planos.map((p) => ({ ...p, desembolso: desembolsoPrevisto(p) }));
    const ativos = lista.filter((p) => p.status !== 'cancelado');
    const semValor = ativos.filter((p) => p.modalidade !== 'estudo' && p.desembolso == null).map((p) => p.titulo);
    return {
      ano,
      planos: lista,
      resumo: {
        qtd: ativos.length,
        adquiridos: ativos.filter((p) => p.status === 'adquirido').length,
        valorBens: Number(ativos.reduce((s, p) => s + Number(p.valor ?? 0), 0).toFixed(2)),
        desembolso: Number(ativos.reduce((s, p) => s + (p.desembolso ?? 0), 0).toFixed(2)),
        semValor,
      },
    };
  }

  private normalizar(d: DadosAquisicao, parcial: boolean): Prisma.PlanoAquisicaoUncheckedUpdateInput {
    const out: Prisma.PlanoAquisicaoUncheckedUpdateInput = {};
    if (d.titulo !== undefined) {
      const t = String(d.titulo ?? '').trim();
      if (!t) throw new BadRequestException('Informe o nome do plano.');
      out.titulo = t.slice(0, 160);
    } else if (!parcial) throw new BadRequestException('Informe o nome do plano.');
    if (d.categoria !== undefined || !parcial) {
      const c = d.categoria ?? 'outro';
      if (!CATEGORIAS.includes(c as never)) throw new BadRequestException('Categoria inválida.');
      out.categoria = c;
    }
    if (d.modalidade !== undefined || !parcial) {
      const m = d.modalidade ?? 'a_vista';
      if (!MODALIDADES.includes(m as never)) throw new BadRequestException('Forma de aquisição inválida.');
      out.modalidade = m;
    }
    if (d.status !== undefined) {
      if (!STATUS.includes(d.status as never)) throw new BadRequestException('Situação inválida.');
      out.status = d.status;
    }
    const dinheiro = (v: number | null | undefined, nome: string) => {
      if (v == null) return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new BadRequestException(`${nome} inválido.`);
      return new Prisma.Decimal(n.toFixed(2));
    };
    if (d.valor !== undefined) out.valor = dinheiro(d.valor, 'Valor');
    if (d.entrada !== undefined) out.entrada = dinheiro(d.entrada, 'Lance/entrada');
    if (d.ano !== undefined) {
      const a = Number(d.ano);
      if (!Number.isInteger(a) || a < 2020 || a > 2100) throw new BadRequestException('Ano inválido.');
      out.ano = a;
    }
    if (d.prazo !== undefined) out.prazo = d.prazo ? String(d.prazo).trim().slice(0, 80) || null : null;
    if (d.dataAlvo !== undefined) {
      if (d.dataAlvo && Number.isNaN(new Date(d.dataAlvo).getTime())) throw new BadRequestException('Data-alvo inválida.');
      out.dataAlvo = d.dataAlvo ? new Date(d.dataAlvo) : null;
    }
    if (d.detalhes !== undefined) out.detalhes = d.detalhes ? String(d.detalhes).trim().slice(0, 4000) || null : null;
    if (d.etapas !== undefined) {
      const et = (d.etapas ?? [])
        .map((e) => ({ texto: String(e?.texto ?? '').trim().slice(0, 200), feito: !!e?.feito }))
        .filter((e) => e.texto)
        .slice(0, 40);
      out.etapas = et.length ? (et as unknown as Prisma.InputJsonValue) : Prisma.DbNull;
    }
    if (d.dependeDeId !== undefined) out.dependeDeId = d.dependeDeId ? Number(d.dependeDeId) : null;
    return out;
  }

  async criar(empresaId: number, d: DadosAquisicao) {
    const dados = this.normalizar(d, false);
    return this.prisma.planoAquisicao.create({
      data: { ...(dados as Prisma.PlanoAquisicaoUncheckedCreateInput), empresaId, ano: (dados.ano as number) ?? new Date().getFullYear() + 1 },
    });
  }

  private async doDono(id: number, empresaId: number) {
    const p = await this.prisma.planoAquisicao.findUnique({ where: { id } });
    if (!p || p.empresaId !== empresaId) throw new NotFoundException(`Plano ${id} não encontrado.`);
    return p;
  }

  async editar(id: number, empresaId: number, d: DadosAquisicao) {
    await this.doDono(id, empresaId);
    if (d.dependeDeId != null && Number(d.dependeDeId) === id) throw new BadRequestException('Um plano não pode depender dele mesmo.');
    return this.prisma.planoAquisicao.update({ where: { id }, data: this.normalizar(d, true) });
  }

  async excluir(id: number, empresaId: number) {
    await this.doDono(id, empresaId);
    await this.prisma.planoAquisicao.updateMany({ where: { empresaId, dependeDeId: id }, data: { dependeDeId: null } });
    await this.prisma.planoAquisicao.delete({ where: { id } });
    return { removido: true, id };
  }
}
