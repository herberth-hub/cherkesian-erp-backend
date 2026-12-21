import { Expedicao, Prisma, PrismaClient } from '@prisma/client';
import { proximoSequencial } from '../common/utils/codigo.util';

/**
 * UMA expedição aberta por pedido, sempre com TUDO o que falta expedir.
 *
 * Regra do Herberth (21/12/2026). Antes cada OP concluída, cada "expedição
 * parcial" e cada clique em "Expedir" abria uma expedição própria com um
 * pedaço do pedido. O PV237 chegou a ter cinco, de uma peça cada; as etiquetas
 * master se misturaram nos pacotes e ninguém enxergava o pedido inteiro.
 *
 * Agora:
 *  - gerar expedição (pelo pedido, pela "parcial" ou pela OP) junta o que falta
 *    na expedição ABERTA do pedido — ou cria uma, se não houver;
 *  - o colaborador vê o pedido completo e bipa só o que vai agora;
 *  - a NF (ou a cobrança) sai só do bipado; o resto volta a "falta expedir" e
 *    vira, na hora, a nova expedição aberta do pedido completo restante.
 *
 * "Aberta" = não despachada e sem NF ativa (pendente/autorizada/simulada).
 */

type Db = PrismaClient | Prisma.TransactionClient;

export type ItemPedidoSaldo = {
  id: number; produtoId: number | null; descricao: string; cor?: string | null;
  quantidade: number; quantidadeExpedida: number | null; valorUnit: unknown;
  grade: unknown; gradeExpedida: unknown;
};
export type SelSaldo = { item: ItemPedidoSaldo; qtd: number; gradeShip?: Record<string, number> };

type ItemSnap = {
  pedidoItemId?: number; produtoId?: number | null; descricao?: string; cor?: string | null;
  quantidade?: number; valorUnit?: number; grade?: Record<string, number> | null;
};

const gradeDe = (g: unknown): Record<string, number> | null =>
  g && typeof g === 'object' && !Array.isArray(g) && Object.keys(g as object).length ? (g as Record<string, number>) : null;

/** O que falta expedir de cada item (por tamanho quando há grade). */
export function saldoDoPedido(itens: ItemPedidoSaldo[]): SelSaldo[] {
  const sel: SelSaldo[] = [];
  for (const it of itens) {
    const grade = gradeDe(it.grade);
    if (grade) {
      const ja = gradeDe(it.gradeExpedida) ?? {};
      const resto: Record<string, number> = {};
      for (const [t, q] of Object.entries(grade)) {
        const r = Number(q) - Number(ja[t] ?? 0);
        if (r > 0) resto[t] = r;
      }
      const qtd = Object.values(resto).reduce((s, q) => s + q, 0);
      if (qtd > 0) sel.push({ item: it, qtd, gradeShip: resto });
    } else {
      const r = it.quantidade - (it.quantidadeExpedida ?? 0);
      if (r > 0) sel.push({ item: it, qtd: r });
    }
  }
  return sel;
}

/** A expedição aberta do pedido (a mais antiga, se por acaso houver mais de uma). */
export async function expedicaoAbertaDoPedido(db: Db, pedidoId: number, excluirId?: number): Promise<Expedicao | null> {
  const candidatas = await db.expedicao.findMany({
    where: {
      pedidoId,
      conferenciaStatus: { not: 'despachado' },
      ...(excluirId ? { id: { not: excluirId } } : {}),
    },
    orderBy: { id: 'asc' },
  });
  if (!candidatas.length) return null;
  const comNota = await db.notaFiscal.findMany({
    where: { expedicaoId: { in: candidatas.map((e) => e.id) }, status: { in: ['pendente', 'autorizada', 'simulada'] } },
    select: { expedicaoId: true },
  });
  const ocupadas = new Set(comNota.map((n) => n.expedicaoId));
  return candidatas.find((e) => !ocupadas.has(e.id)) ?? null;
}

/** Soma o saldo ao retrato de uma expedição (mesmo item do pedido = mesma linha). */
export function somarAoRetrato(snap: ItemSnap[], sel: SelSaldo[]): ItemSnap[] {
  const novo = snap.map((s) => ({ ...s, grade: s.grade ? { ...s.grade } : s.grade ?? null }));
  for (const { item, qtd, gradeShip } of sel) {
    const linha = novo.find((s) => s.pedidoItemId === item.id);
    if (!linha) {
      novo.push({
        pedidoItemId: item.id, produtoId: item.produtoId, descricao: item.descricao, cor: item.cor ?? null,
        quantidade: qtd, valorUnit: Number(item.valorUnit), grade: gradeShip ?? null,
      });
      continue;
    }
    linha.quantidade = Number(linha.quantidade ?? 0) + qtd;
    if (gradeShip) {
      const g: Record<string, number> = { ...(linha.grade ?? {}) };
      for (const [t, q] of Object.entries(gradeShip)) g[t] = Number(g[t] ?? 0) + Number(q);
      linha.grade = g;
    }
  }
  return novo;
}

/** Abate do pedido o que entrou na expedição e acerta a etapa/status do pedido. */
async function abaterDoPedido(tx: Db, pedidoId: number, sel: SelSaldo[]) {
  for (const { item, qtd, gradeShip } of sel) {
    let novaGrade: Record<string, number> | undefined;
    if (gradeShip) {
      novaGrade = { ...(gradeDe(item.gradeExpedida) ?? {}) };
      for (const [t, q] of Object.entries(gradeShip)) novaGrade[t] = Number(novaGrade[t] ?? 0) + Number(q);
    }
    await tx.pedidoItem.update({
      where: { id: item.id },
      data: { quantidadeExpedida: { increment: qtd }, ...(novaGrade ? { gradeExpedida: novaGrade as unknown as Prisma.InputJsonValue } : {}) },
    });
  }
  const atual = await tx.pedidoItem.findMany({ where: { pedidoId }, select: { quantidade: true, quantidadeExpedida: true } });
  const totalmente = atual.every((i) => (i.quantidadeExpedida ?? 0) >= i.quantidade);
  await tx.pedido.update({
    where: { id: pedidoId },
    data: totalmente ? { etapa: 'expedicao', status: 'Expedição' } : { status: 'Expedição parcial' },
  });
}

/** Junta o saldo na expedição aberta. Se ela estava toda bipada, volta a "conferindo". */
export async function juntarNaExpedicao(tx: Db, exp: Expedicao, sel: SelSaldo[]): Promise<Expedicao> {
  if (!sel.length) return exp;
  const snap = ((exp.itens as ItemSnap[] | null) ?? []);
  const itens = somarAoRetrato(snap, sel);
  const pecas = itens.reduce((s, i) => s + Number(i.quantidade ?? 0), 0);
  const completa = (exp.pecasConferidas ?? 0) >= pecas;
  const atualizada = await tx.expedicao.update({
    where: { id: exp.id },
    data: {
      itens: itens as unknown as Prisma.InputJsonValue,
      pecas,
      parcial: false,
      ...(exp.conferenciaStatus === 'pendente' ? {} : completa ? {} : { conferenciaStatus: 'conferindo', conferidoEm: null }),
    },
  });
  await abaterDoPedido(tx, exp.pedidoId!, sel);
  return atualizada;
}

type PedidoParaExp = {
  id: number; clienteId: number;
  cliente: { logradouro: string | null; cidadeUf: string | null; municipio: string | null; uf: string | null; cep: string | null };
};

/** Cria a expedição do saldo (numeração EXP-NNNN). */
export async function criarExpedicaoDoSaldo(tx: Db, pedido: PedidoParaExp, sel: SelSaldo[]): Promise<Expedicao> {
  const itensSnap = somarAoRetrato([], sel);
  const pecas = sel.reduce((s, x) => s + x.qtd, 0) || 1;
  const c = pedido.cliente;
  const cidadeUf = c.cidadeUf ?? (c.municipio && c.uf ? `${c.municipio}/${c.uf}` : undefined);
  const existentes = await tx.expedicao.findMany({ select: { numero: true } });
  const numero = proximoSequencial('EXP', existentes.map((e) => e.numero), { pad: 4, separador: '-' });
  const exp = await tx.expedicao.create({
    data: {
      numero, pedidoId: pedido.id, clienteId: pedido.clienteId, pecas,
      endereco: c.logradouro ?? undefined, cidadeUf, cep: c.cep ?? undefined,
      volumes: 1, rastreio: `BR${Date.now().toString(36).toUpperCase()}CK`, status: 'Separado',
      parcial: false, itens: itensSnap as unknown as Prisma.InputJsonValue,
    },
  });
  await abaterDoPedido(tx, pedido.id, sel);
  return exp;
}

/**
 * Garante a expedição do pedido COMPLETO restante: junta o saldo na aberta ou
 * cria uma. Devolve a expedição (ou null quando não falta nada e não há aberta).
 */
export async function garantirExpedicaoDoPedido(
  prisma: PrismaClient, pedidoId: number, excluirId?: number,
): Promise<{ exp: Expedicao | null; criou: boolean; juntou: number }> {
  const pedido = await prisma.pedido.findUnique({ where: { id: pedidoId }, include: { itens: true, cliente: true } });
  if (!pedido || pedido.etapa === 'cancelado' || pedido.etapa === 'orcamento') return { exp: null, criou: false, juntou: 0 };
  const sel = saldoDoPedido(pedido.itens as ItemPedidoSaldo[]);
  const aberta = await expedicaoAbertaDoPedido(prisma, pedidoId, excluirId);
  const juntou = sel.reduce((s, x) => s + x.qtd, 0);
  if (aberta) {
    if (!sel.length) return { exp: aberta, criou: false, juntou: 0 };
    const exp = await prisma.$transaction((tx) => juntarNaExpedicao(tx, aberta, sel), { maxWait: 15_000, timeout: 30_000 });
    return { exp, criou: false, juntou };
  }
  if (!sel.length) return { exp: null, criou: false, juntou: 0 };
  const exp = await prisma.$transaction((tx) => criarExpedicaoDoSaldo(tx, pedido, sel), { maxWait: 15_000, timeout: 30_000 });
  return { exp, criou: true, juntou };
}
