import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { resolverItensDaExpedicao } from '../expedicoes/itens-expedicao';

@Injectable()
export class EmbalagensService {
  constructor(private readonly prisma: PrismaService) {}

  findAll(empresaId: number) {
    return this.prisma.embalagem.findMany({ where: { empresaId, ativo: true }, orderBy: [{ tipo: 'asc' }, { nome: 'asc' }] });
  }

  async salvar(empresaId: number, dto: { id?: number; tipo?: string; nome?: string; pesoVazio?: number; comprimento?: number; largura?: number; altura?: number; capacidade?: number }) {
    const data = {
      tipo: dto.tipo === 'fardo' ? 'fardo' : 'caixa',
      nome: (dto.nome || '').trim() || 'Embalagem',
      pesoVazio: new Prisma.Decimal(Number(dto.pesoVazio || 0).toFixed(3)),
      comprimento: dto.comprimento != null ? Math.round(Number(dto.comprimento)) : null,
      largura: dto.largura != null ? Math.round(Number(dto.largura)) : null,
      altura: dto.altura != null ? Math.round(Number(dto.altura)) : null,
      capacidade: dto.capacidade != null ? Math.round(Number(dto.capacidade)) : null,
    };
    if (dto.id) {
      const ex = await this.prisma.embalagem.findUnique({ where: { id: dto.id } });
      if (!ex || ex.empresaId !== empresaId) throw new NotFoundException('Embalagem não encontrada.');
      return this.prisma.embalagem.update({ where: { id: dto.id }, data });
    }
    return this.prisma.embalagem.create({ data: { empresaId, ...data } });
  }

  async remover(empresaId: number, id: number) {
    const ex = await this.prisma.embalagem.findUnique({ where: { id } });
    if (!ex || ex.empresaId !== empresaId) throw new NotFoundException('Embalagem não encontrada.');
    await this.prisma.embalagem.update({ where: { id }, data: { ativo: false } });
    return { ok: true };
  }

  /** Peso líquido/bruto + volumes de um PEDIDO, a partir do peso por tamanho e das
   *  embalagens (caixa/fardo) dos produtos + embalagem unitária global. */
  async pesoDoPedido(empresaId: number, pedidoId: number) {
    const pedido = await this.prisma.pedido.findFirst({ where: { id: pedidoId, empresaId }, include: { itens: true } });
    if (!pedido) throw new NotFoundException('Pedido não encontrado.');
    return this.pesoDosItens(empresaId, pedido.itens.map((i) => ({ produtoId: i.produtoId, quantidade: i.quantidade, grade: i.grade as Record<string, number> | null })));
  }

  /**
   * Peso/volumes + O QUE VAI NA NOTA de uma EXPEDIÇÃO — é o que o popup de
   * emissão da NF-e mostra.
   *
   * O popup calculava tudo pelo pedido inteiro: numa expedição de 15 peças de um
   * pedido de 244 ele dizia "244 peças" e a pessoa não tinha como ver, antes de
   * emitir, o que a nota ia levar. Agora a conta é da expedição (retrato ou
   * conferência) e os volumes são os que foram de fato montados na bipagem.
   * Só lê — não grava retrato nem mexe no pedido.
   */
  async pesoDaExpedicao(empresaId: number, expedicaoId: number) {
    const exp = await this.prisma.expedicao.findUnique({ where: { id: expedicaoId }, omit: { canhotoImg: true } });
    const dono = exp ? await this.prisma.cliente.findUnique({ where: { id: exp.clienteId }, select: { empresaId: true } }) : null;
    if (!exp || !dono || dono.empresaId !== empresaId) throw new NotFoundException('Expedição não encontrada.');
    const pedido = exp.pedidoId
      ? await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true } })
      : null;
    const r = await resolverItensDaExpedicao(this.prisma, exp, pedido);
    const peso = await this.pesoDosItens(empresaId, r.itens.map((i) => ({ produtoId: i.produtoId, quantidade: i.quantidade, grade: i.grade ?? null })));
    // Volumes: os que a conferência montou (caixa/fardo com peça dentro) valem
    // mais do que a estimativa pelo cadastro de embalagem.
    const montados = ((exp.caixas as Array<{ pecas?: number }> | null) ?? []).filter((c) => (Number(c.pecas) || 0) > 0).length;
    // Mesmo valor que a NF usa: pedido inteiro = total do pedido; senão, soma dos itens.
    const valor = r.origem === 'pedido' && pedido
      ? Number(pedido.valorTotal)
      : r.itens.reduce((s, i) => s + i.quantidade * (Number(i.valorUnit) || 0), 0);
    return {
      ...peso,
      volumes: montados || peso.volumes,
      volumesDaConferencia: montados,
      expedicao: exp.numero,
      pedido: pedido?.numero ?? null,
      origem: r.origem,
      pendencias: r.pendencias,
      totalPedido: r.totalPedido,
      conferidas: exp.pecasConferidas,
      pecasExpedicao: exp.pecas,
      valor: Number(valor.toFixed(2)),
      bonificacao: !!pedido?.bonificacao,
      itens: r.itens.map((i) => ({ descricao: i.descricao, cor: i.cor ?? null, quantidade: i.quantidade, grade: i.grade ?? null, valorUnit: Number(i.valorUnit) || 0 })),
    };
  }

  /** Peso líquido/bruto + volumes de uma lista de itens (produto · quantidade · grade). */
  private async pesoDosItens(empresaId: number, itens: Array<{ produtoId: number | null; quantidade: number; grade?: Record<string, number> | null }>) {
    const emp = await this.prisma.empresa.findUnique({ where: { id: empresaId }, select: { pesoEmbalagemUnit: true } });
    const embUnit = Number(emp?.pesoEmbalagemUnit || 0);
    const prodIds = itens.map((i) => i.produtoId).filter((x): x is number => x != null);
    const prods = prodIds.length ? await this.prisma.produto.findMany({ where: { id: { in: prodIds } }, select: { id: true, pesoUnitario: true, pesoPorTamanho: true, caixaId: true, pecasPorCaixa: true, fardoId: true, pecasPorFardo: true } }) : [];
    const pmap = new Map(prods.map((p) => [p.id, p]));
    const embIds = [...new Set(prods.flatMap((p) => [p.caixaId, p.fardoId]).filter((x): x is number => x != null))];
    const embs = embIds.length ? await this.prisma.embalagem.findMany({ where: { id: { in: embIds } } }) : [];
    const embMap = new Map(embs.map((e) => [e.id, e]));

    let pesoLiquido = 0, pesoEmbalagens = 0, volumes = 0, totalPecas = 0;
    let dimensoes: string | null = null;
    let semPeso = 0;
    for (const it of itens) {
      const prod = it.produtoId ? pmap.get(it.produtoId) : null;
      const grade = it.grade ?? null;
      const porTam: Record<string, number> = grade && Object.keys(grade).length ? grade : { 'ÚNICO': it.quantidade };
      const pt = (prod?.pesoPorTamanho as Record<string, number> | null) ?? {};
      const pUnit = Number(prod?.pesoUnitario || 0);
      let qtdItem = 0;
      for (const [t, q] of Object.entries(porTam)) {
        const qn = Number(q) || 0;
        qtdItem += qn;
        const pw = Number(pt[t.toUpperCase()] ?? pUnit);
        if (!pw) semPeso += qn;
        pesoLiquido += pw * qn;
      }
      totalPecas += qtdItem;
      // Embalagens: usa caixa se configurada; senão fardo.
      if (prod?.pecasPorCaixa && prod.pecasPorCaixa > 0 && prod.caixaId) {
        const nc = Math.ceil(qtdItem / prod.pecasPorCaixa);
        const cx = embMap.get(prod.caixaId);
        volumes += nc; pesoEmbalagens += nc * Number(cx?.pesoVazio || 0);
        if (!dimensoes && cx?.comprimento) dimensoes = `${cx.comprimento} x ${cx.largura ?? 0} x ${cx.altura ?? 0}`;
      } else if (prod?.pecasPorFardo && prod.pecasPorFardo > 0 && prod.fardoId) {
        const nf = Math.ceil(qtdItem / prod.pecasPorFardo);
        const fd = embMap.get(prod.fardoId);
        volumes += nf; pesoEmbalagens += nf * Number(fd?.pesoVazio || 0);
        if (!dimensoes && fd?.comprimento) dimensoes = `${fd.comprimento} x ${fd.largura ?? 0} x ${fd.altura ?? 0}`;
      }
    }
    const pesoBruto = pesoLiquido + pesoEmbalagens + embUnit * totalPecas;
    return {
      pesoLiquido: Number(pesoLiquido.toFixed(3)),
      pesoBruto: Number(pesoBruto.toFixed(3)),
      volumes: volumes || 1,
      dimensoes,
      pecas: totalPecas,
      semPeso, // peças sem peso cadastrado (não entraram no cálculo)
    };
  }
}
