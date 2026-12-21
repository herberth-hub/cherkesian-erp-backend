import { Prisma, PrismaClient } from '@prisma/client';
import { garantirExpedicaoDoPedido } from './expedicao-unica';

/**
 * O QUE UMA EXPEDIÇÃO REALMENTE LEVA.
 *
 * A NF-e, o peso do DANFE e a cobrança de uma expedição saem do "retrato" dos
 * itens gravado nela (`Expedicao.itens`). Expedição gerada pelo pedido (total ou
 * parcial) sempre nasce com esse retrato.
 *
 * O buraco: a expedição criada pelo formulário manual ("Nova expedição", só
 * cliente + pedido + nº de peças) NÃO tem retrato. Sem ele, tudo caía no PEDIDO
 * INTEIRO — a EXP-0212 conferiu e despachou 15 peças do PV109 e a NF ia sair
 * com as 244 do pedido (R$ 18.024,28 em vez do que saiu de fato).
 *
 * Aqui mora a regra única, usada pela NF, pelo popup de emissão e pela cobrança:
 *   1. tem retrato                    → vale o retrato;
 *   2. sem retrato, leva o pedido todo → vale o pedido (comportamento antigo);
 *   3. sem retrato, leva só uma parte  → vale o que foi CONFERIDO (bipado),
 *      casado com os itens do pedido. O que não casar vira PENDÊNCIA e trava
 *      a emissão — nunca mais "na dúvida, fatura o pedido inteiro".
 *   4. tem retrato, mas a conferência parou no meio → vale o CONFERIDO. A
 *      EXP-0217 nasceu com as 800 peças do PV116, só 306 foram bipadas e
 *      saíram em 4 fardos, e a NF 1/002907 saiu com as 800 (R$ 36.400). O que
 *      não foi bipado volta a "falta expedir" no pedido.
 */

export type ItemExpedicao = {
  pedidoItemId?: number | null;
  produtoId: number | null;
  descricao: string;
  cor?: string | null;
  quantidade: number;
  valorUnit: number;
  grade?: Record<string, number> | null;
};

/** Uma linha do que foi bipado: produto (quando a etiqueta resolve) · cor · tamanho. */
export type LinhaConferida = {
  produtoId: number | null;
  descricao: string;
  cor: string | null;
  tamanho: string | null;
  qtd: number;
};

export type ItemPedidoBase = {
  id: number;
  produtoId: number | null;
  descricao: string;
  cor: string | null;
  quantidade: number;
  quantidadeExpedida: number | null;
  valorUnit: Prisma.Decimal | number | string;
  grade: unknown;
  gradeExpedida: unknown;
};

export type OrigemItens = 'retrato' | 'pedido' | 'conferido' | 'conferido-parcial' | 'indefinido';

export type ItensResolvidos = {
  origem: OrigemItens;
  itens: ItemExpedicao[];
  /** Motivos pelos quais não dá para saber o que vai na nota. Vazio = pode emitir. */
  pendencias: string[];
  totalPedido: number;
  /** Caso 4: o que estava no retrato e NÃO foi bipado — volta para o pedido. */
  devolver?: ItemExpedicao[];
};

const norm = (s: unknown) => String(s ?? '').trim().toUpperCase().replace(/\s+/g, ' ');

/** "G1 (FRISO VERMELHO)" → "G1" — mesmo critério da conferência. */
export function normTamanho(s?: string | null): string {
  return String(s ?? '').trim().toUpperCase().split(/[\s(]/)[0];
}

/** Casa a cor do item do pedido com a cor da etiqueta (código numérico tem prioridade). */
export function corCombina(itemCor?: string | null, stockCor?: string | null): boolean {
  if (!itemCor) return true;
  const ic = norm(itemCor);
  const sc = norm(stockCor);
  if (!sc) return false;
  const itok = (ic.match(/^\d+/) || [])[0];
  const stok = (sc.match(/^\d+/) || [])[0];
  if (stok) return itok ? itok === stok : sc.includes(ic.split(' ')[0]);
  const iw = ic.replace(/^\d+\s*/, '').replace(/\bLOTE.*$/, '').trim().split(' ').filter(Boolean);
  const sw = sc.replace(/^\d+\s*/, '').replace(/\bLOTE.*$/, '').trim().split(' ').filter(Boolean);
  return !!(iw[0] && sw[0] && iw[0] === sw[0]);
}

const gradeDe = (g: unknown): Record<string, number> | null => {
  if (!g || typeof g !== 'object') return null;
  const o = g as Record<string, number>;
  return Object.keys(o).length ? o : null;
};

/** O que ainda falta expedir de um item do pedido (por tamanho quando há grade). */
export function residualDoItem(it: ItemPedidoBase): { porTamanho: Record<string, number> | null; total: number } {
  const grade = gradeDe(it.grade);
  if (grade) {
    const ja = gradeDe(it.gradeExpedida) ?? {};
    const porTamanho: Record<string, number> = {};
    for (const [t, q] of Object.entries(grade)) porTamanho[t] = Math.max(0, (Number(q) || 0) - (Number(ja[t]) || 0));
    return { porTamanho, total: Object.values(porTamanho).reduce((s, q) => s + q, 0) };
  }
  return { porTamanho: null, total: Math.max(0, it.quantidade - (it.quantidadeExpedida ?? 0)) };
}

/**
 * Casa o CONFERIDO com os itens do pedido. Função pura (sem banco) — testada.
 *
 * `canon` resolve produto equivalente (a etiqueta pode ser CAL-003 e o pedido
 * CAL-004). Casa primeiro por produto, depois por descrição idêntica; a cor
 * precisa combinar; o tamanho precisa existir no item e ter saldo em aberto.
 */
export function casarConferidoComPedido(
  conferido: LinhaConferida[],
  pedItens: ItemPedidoBase[],
  canon: (produtoId: number | null) => number | null = (id) => id,
): { itens: ItemExpedicao[]; pendencias: string[] } {
  const pendencias: string[] = [];
  // Saldo em aberto de cada item, consumido à medida que o conferido é alocado.
  const saldo = new Map<number, { porTamanho: Record<string, number> | null; total: number }>();
  for (const it of pedItens) saldo.set(it.id, residualDoItem(it));
  const alocado = new Map<number, { total: number; grade: Record<string, number> }>();

  for (const l of conferido) {
    const qtd = Math.floor(Number(l.qtd) || 0);
    if (qtd <= 0) continue;
    const rotulo = `${l.descricao}${l.cor ? ' · ' + l.cor : ''}${l.tamanho ? ' · ' + l.tamanho : ''}`;
    const doProduto = pedItens.filter((it) =>
      (l.produtoId != null && it.produtoId != null && canon(it.produtoId) === canon(l.produtoId))
      || norm(it.descricao) === norm(l.descricao));
    const candidatos = doProduto.filter((it) => corCombina(it.cor, l.cor));
    if (!candidatos.length) {
      pendencias.push(doProduto.length
        ? `${qtd} × ${rotulo}: a cor não bate com a do item do pedido.`
        : `${qtd} × ${rotulo}: não corresponde a nenhum item do pedido.`);
      continue;
    }
    const tam = normTamanho(l.tamanho);
    let falta = qtd;
    let temTamanho = false;
    for (const it of candidatos) {
      if (falta <= 0) break;
      const s = saldo.get(it.id)!;
      const a = alocado.get(it.id) ?? { total: 0, grade: {} };
      if (s.porTamanho) {
        const chave = Object.keys(s.porTamanho).find((t) => normTamanho(t) === tam);
        if (!chave) continue;
        temTamanho = true;
        const usa = Math.min(falta, s.porTamanho[chave]);
        if (usa <= 0) continue;
        s.porTamanho[chave] -= usa; s.total -= usa;
        a.grade[chave] = (a.grade[chave] ?? 0) + usa; a.total += usa;
        falta -= usa;
      } else {
        temTamanho = true;
        const usa = Math.min(falta, s.total);
        if (usa <= 0) continue;
        s.total -= usa; a.total += usa; falta -= usa;
      }
      alocado.set(it.id, a);
    }
    if (falta > 0) {
      pendencias.push(temTamanho
        ? `${rotulo}: ${qtd} conferida(s), mas o pedido só tem ${qtd - falta} em aberto — ${falta} a mais.`
        : `${qtd} × ${rotulo}: o pedido não tem o tamanho ${l.tamanho ?? '—'} neste item.`);
    }
  }

  const itens: ItemExpedicao[] = [];
  for (const it of pedItens) {
    const a = alocado.get(it.id);
    if (!a || a.total <= 0) continue;
    itens.push({
      pedidoItemId: it.id,
      produtoId: it.produtoId,
      descricao: it.descricao,
      cor: it.cor ?? null,
      quantidade: a.total,
      valorUnit: Number(it.valorUnit),
      grade: Object.keys(a.grade).length ? a.grade : null,
    });
  }
  return { itens, pendencias };
}

type Db = Prisma.TransactionClient;
export type ExpBase = { id: number; numero: string; pedidoId: number | null; pecas: number; pecasConferidas: number; itens: unknown; caixas: unknown };
type CaixaJson = { numero?: number; pecas?: number; codigos?: string[]; conteudo?: Array<{ descricao?: string; cor?: string | null; tamanho?: string | null; qtd?: number }> };

/** Soma linhas iguais (mesmo produto · descrição · cor · tamanho) numa só. */
function somarLinhas(linhas: LinhaConferida[]): LinhaConferida[] {
  const acc = new Map<string, LinhaConferida>();
  for (const l of linhas) {
    const k = `${l.produtoId ?? ''}|${norm(l.descricao)}|${norm(l.cor)}|${normTamanho(l.tamanho)}`;
    const cur = acc.get(k);
    if (cur) cur.qtd += l.qtd; else acc.set(k, { ...l });
  }
  return [...acc.values()];
}

/** O que foi bipado em UM volume (caixa/fardo) da expedição. */
export type VolumeConferido = { numero: number; tipo: string | null; pecas: number; linhas: LinhaConferida[] };

/**
 * Lê o que foi bipado, VOLUME A VOLUME, com o produto de cada etiqueta quando
 * ela resolve. É a mesma leitura que a NF usa — só que sem juntar as caixas,
 * para quem precisa dizer o que vai dentro de cada uma (declaração de conteúdo).
 */
export async function lerConferidoPorVolume(db: Db, exp: { caixas: unknown }): Promise<VolumeConferido[]> {
  const caixas = (exp.caixas as CaixaJson[] | null) ?? [];
  const codigos = [...new Set(caixas.flatMap((c) => c.codigos ?? []).filter((c) => !/^KIT-/i.test(c)))];
  const unidades = codigos.length
    ? await db.unidadeEstoque.findMany({ where: { codigo: { in: codigos } }, select: { codigo: true, produtoId: true, descricao: true, cor: true, tamanho: true } })
    : [];
  const porCodigo = new Map(unidades.map((u) => [u.codigo, u]));
  return caixas.map((c, idx) => {
    const cods = c.codigos ?? [];
    const achadas = cods.map((x) => porCodigo.get(x)).filter((u): u is NonNullable<typeof u> => !!u);
    // Volume montado SÓ por etiqueta unitária: usa a etiqueta (traz o produto).
    // Qualquer outra coisa (kit, caixa montada à mão): usa o conteúdo descrito.
    const linhas: LinhaConferida[] = (cods.length && achadas.length === cods.length && achadas.length === (Number(c.pecas) || 0))
      ? achadas.map((u) => ({ produtoId: u.produtoId, descricao: u.descricao ?? u.codigo, cor: u.cor ?? null, tamanho: u.tamanho ?? null, qtd: 1 }))
      : (c.conteudo ?? []).map((l) => ({ produtoId: null, descricao: l.descricao ?? '', cor: l.cor ?? null, tamanho: l.tamanho ?? null, qtd: Number(l.qtd) || 0 }));
    return {
      numero: Number(c.numero) || idx + 1,
      tipo: (c as { tipo?: string | null }).tipo ?? null,
      pecas: Number(c.pecas) || 0,
      linhas: somarLinhas(linhas),
    };
  });
}

/** Lê o que foi bipado nos volumes, com o produto de cada etiqueta quando ela resolve. */
async function lerConferido(db: Db, exp: ExpBase): Promise<LinhaConferida[]> {
  return somarLinhas((await lerConferidoPorVolume(db, exp)).flatMap((v) => v.linhas));
}

/** Resolve os itens da expedição. SÓ LÊ — quem grava é `garantirItensDaExpedicao`. */
export async function resolverItensDaExpedicao(
  db: Db,
  exp: ExpBase,
  pedido: { numero: string; itens: ItemPedidoBase[] } | null,
): Promise<ItensResolvidos> {
  const retrato = (exp.itens as ItemExpedicao[] | null) ?? [];
  const totalPedido = (pedido?.itens ?? []).reduce((s, i) => s + i.quantidade, 0);
  if (retrato.length) {
    const noRetrato = retrato.reduce((s, i) => s + (Number(i.quantidade) || 0), 0);
    const parcial = exp.pecasConferidas > 0 && exp.pecasConferidas < noRetrato;
    if (!parcial) return { origem: 'retrato', itens: retrato, pendencias: [], totalPedido };
    return conferidoDoRetrato(db, exp, retrato, totalPedido);
  }
  if (!pedido) return { origem: 'indefinido', itens: [], pendencias: [], totalPedido: 0 };

  const doPedido = (): ItemExpedicao[] => pedido.itens.map((i) => ({
    pedidoItemId: i.id, produtoId: i.produtoId, descricao: i.descricao, cor: i.cor ?? null,
    quantidade: i.quantidade, valorUnit: Number(i.valorUnit), grade: gradeDe(i.grade),
  }));
  // Leva o pedido inteiro: é o caso antigo, continua valendo o pedido. Pedido
  // sem itens (lançado só pelo valor) também: não há contra o que conferir.
  if (!totalPedido || exp.pecas === totalPedido) return { origem: 'pedido', itens: doPedido(), pendencias: [], totalPedido };

  // Leva só uma parte e não há retrato: o que vale é o que foi conferido.
  const conferido = await lerConferido(db, exp);
  const bipadas = conferido.reduce((s, l) => s + l.qtd, 0);
  if (!bipadas) {
    return {
      origem: 'indefinido', itens: [], totalPedido,
      pendencias: [`${exp.numero} leva ${exp.pecas} peça(s) de um pedido de ${totalPedido} (${pedido.numero}) e não tem conferência bipada — não dá para saber quais itens/tamanhos saíram.`],
    };
  }
  const ids = [...new Set([...pedido.itens.map((i) => i.produtoId), ...conferido.map((l) => l.produtoId)].filter((x): x is number => x != null))];
  const equiv = ids.length ? await db.produto.findMany({ where: { id: { in: ids } }, select: { id: true, equivalenteId: true } }) : [];
  const mapa = new Map(equiv.map((p) => [p.id, p.equivalenteId ?? p.id]));
  const canon = (id: number | null) => (id == null ? null : (mapa.get(id) ?? id));

  const { itens, pendencias } = casarConferidoComPedido(conferido, pedido.itens, canon);
  if (bipadas !== exp.pecasConferidas) {
    pendencias.push(`Os volumes somam ${bipadas} peça(s), mas a conferência registra ${exp.pecasConferidas}.`);
  }
  return { origem: pendencias.length ? 'indefinido' : 'conferido', itens, pendencias, totalPedido };
}

/** Caso 4: conferência parcial sobre um retrato — vale o bipado, o resto volta ao pedido. */
async function conferidoDoRetrato(db: Db, exp: ExpBase, retrato: ItemExpedicao[], totalPedido: number): Promise<ItensResolvidos> {
  const conferido = await lerConferido(db, exp);
  const bipadas = conferido.reduce((s, l) => s + l.qtd, 0);
  if (!bipadas) {
    return {
      origem: 'indefinido', itens: [], totalPedido,
      pendencias: [`${exp.numero} tem ${exp.pecasConferidas} peça(s) conferida(s), mas os volumes não dizem quais — não dá para saber o que a nota leva.`],
    };
  }
  // Cada linha do retrato vira um "item" cujo saldo é o que ela leva.
  const base: ItemPedidoBase[] = retrato.map((r, i) => ({
    id: i + 1, produtoId: r.produtoId, descricao: r.descricao, cor: r.cor ?? null, quantidade: Number(r.quantidade) || 0,
    quantidadeExpedida: 0, valorUnit: r.valorUnit, grade: r.grade ?? null, gradeExpedida: null,
  }));
  const ids = [...new Set([...retrato.map((i) => i.produtoId), ...conferido.map((l) => l.produtoId)].filter((x): x is number => x != null))];
  const equiv = ids.length ? await db.produto.findMany({ where: { id: { in: ids } }, select: { id: true, equivalenteId: true } }) : [];
  const mapa = new Map(equiv.map((p) => [p.id, p.equivalenteId ?? p.id]));
  const canon = (id: number | null) => (id == null ? null : (mapa.get(id) ?? id));
  const casado = casarConferidoComPedido(conferido, base, canon);
  const pendencias = [...casado.pendencias];
  if (bipadas !== exp.pecasConferidas) pendencias.push(`Os volumes somam ${bipadas} peça(s), mas a conferência registra ${exp.pecasConferidas}.`);

  const porLinha = new Map(casado.itens.map((it) => [it.pedidoItemId as number, it]));
  const itens: ItemExpedicao[] = [];
  const devolver: ItemExpedicao[] = [];
  retrato.forEach((r, i) => {
    const vai = porLinha.get(i + 1);
    if (vai) itens.push({ ...r, quantidade: vai.quantidade, grade: vai.grade ?? null });
    const g = gradeDe(r.grade);
    if (g) {
      const resto: Record<string, number> = {};
      for (const [t, q] of Object.entries(g)) { const d = (Number(q) || 0) - (Number(vai?.grade?.[t]) || 0); if (d > 0) resto[t] = d; }
      const tot = Object.values(resto).reduce((a, b) => a + b, 0);
      if (tot > 0) devolver.push({ ...r, quantidade: tot, grade: resto });
    } else {
      const d = (Number(r.quantidade) || 0) - (vai?.quantidade ?? 0);
      if (d > 0) devolver.push({ ...r, quantidade: d, grade: null });
    }
  });
  return { origem: pendencias.length ? 'indefinido' : 'conferido-parcial', itens, pendencias, totalPedido, devolver };
}

/**
 * Caso 4, gravando: a expedição passa a levar só o bipado e o que não foi
 * bipado volta para "falta expedir" no pedido (desfaz o abatimento do retrato).
 */
export async function reduzirAoConferido(
  db: Db,
  exp: { id: number },
  itens: ItemExpedicao[],
  devolver: ItemExpedicao[],
  pedItens: ItemPedidoBase[],
) {
  for (const d of devolver) {
    const it = (d.pedidoItemId != null ? pedItens.find((p) => p.id === d.pedidoItemId) : undefined)
      ?? pedItens.find((p) => p.produtoId != null && p.produtoId === d.produtoId && corCombina(p.cor, d.cor ?? null))
      ?? pedItens.find((p) => norm(p.descricao) === norm(d.descricao) && corCombina(p.cor, d.cor ?? null));
    if (!it) continue;
    let novaGrade: Record<string, number> | undefined;
    if (d.grade) {
      novaGrade = { ...(gradeDe(it.gradeExpedida) ?? {}) };
      for (const [t, q] of Object.entries(d.grade)) {
        const k = Object.keys(novaGrade).find((x) => normTamanho(x) === normTamanho(t)) ?? t;
        novaGrade[k] = Math.max(0, (Number(novaGrade[k]) || 0) - (Number(q) || 0));
      }
    }
    await db.pedidoItem.update({
      where: { id: it.id },
      data: { quantidadeExpedida: Math.max(0, (it.quantidadeExpedida ?? 0) - d.quantidade), ...(novaGrade ? { gradeExpedida: novaGrade as unknown as Prisma.InputJsonValue } : {}) },
    });
  }
  const pecas = itens.reduce((s, i) => s + i.quantidade, 0);
  return db.expedicao.update({ where: { id: exp.id }, data: { itens: itens as unknown as Prisma.InputJsonValue, pecas, parcial: true } });
}

/**
 * Grava o retrato numa expedição que não tinha (casos 'conferido') e abate o
 * expedido do pedido — deixa a expedição igual a uma parcial gerada pelo pedido,
 * que é o que a NF, o desmembramento (PVxxx-N) e o cancelamento esperam.
 * Poucas idas ao banco, de propósito (o pooler do Neon derruba transação longa).
 */
export async function gravarRetrato(
  db: Db,
  exp: { id: number; numero: string; pedidoId: number | null },
  itens: ItemExpedicao[],
  pedItens: ItemPedidoBase[],
) {
  const porId = new Map(pedItens.map((i) => [i.id, i]));
  for (const s of itens) {
    const it = s.pedidoItemId != null ? porId.get(s.pedidoItemId) : undefined;
    if (!it) continue;
    let novaGrade: Record<string, number> | undefined;
    if (s.grade) {
      novaGrade = { ...(gradeDe(it.gradeExpedida) ?? {}) };
      for (const [t, q] of Object.entries(s.grade)) novaGrade[t] = (Number(novaGrade[t]) || 0) + (Number(q) || 0);
    }
    await db.pedidoItem.update({
      where: { id: it.id },
      data: { quantidadeExpedida: { increment: s.quantidade }, ...(novaGrade ? { gradeExpedida: novaGrade as unknown as Prisma.InputJsonValue } : {}) },
    });
  }
  return db.expedicao.update({
    where: { id: exp.id },
    data: { itens: itens as unknown as Prisma.InputJsonValue, parcial: true },
  });
}

/** Rastro de quem definiu o retrato e por quê (fora da transação: log não derruba a gravação). */
export async function logRetrato(
  db: Db,
  exp: { id: number; numero: string },
  itens: ItemExpedicao[],
  usuario: string,
  motivo: string,
) {
  const pecas = itens.reduce((s, i) => s + i.quantidade, 0);
  await db.log.create({
    data: {
      usuario, acao: 'expedicao.itens.definidos',
      detalhe: `${exp.numero}: ${pecas} peça(s) em ${itens.length} item(ns) — ${motivo}`.slice(0, 500),
      entidade: 'Expedicao', entidadeId: String(exp.id),
    },
  }).catch(() => undefined);
}

/**
 * Usado por quem vai EMITIR ou COBRAR: devolve os itens que a expedição leva e,
 * quando eles vieram da conferência, grava o retrato antes. Com pendência, não
 * grava nada — devolve as pendências para o chamador recusar a operação.
 */
export async function garantirItensDaExpedicao(
  prisma: PrismaClient,
  exp: ExpBase,
  pedido: { numero: string; itens: ItemPedidoBase[] } | null,
  usuario: string,
  motivo: string,
): Promise<ItensResolvidos & { gravou: boolean }> {
  const r = await resolverItensDaExpedicao(prisma, exp, pedido);
  if (r.origem === 'conferido-parcial' && pedido) {
    await prisma.$transaction((tx) => reduzirAoConferido(tx, exp, r.itens, r.devolver ?? [], pedido.itens), { maxWait: 15_000, timeout: 30_000 });
    const devolvidas = (r.devolver ?? []).reduce((s, i) => s + i.quantidade, 0);
    await logRetrato(prisma, exp, r.itens, usuario, `${motivo}; conferência parcial: ${devolvidas} peça(s) não bipada(s) voltaram a "falta expedir"`);
    await expedicaoDoRestante(prisma, exp, usuario);
    return { ...r, gravou: true };
  }
  if (r.origem !== 'conferido' || !pedido) return { ...r, gravou: false };
  await prisma.$transaction((tx) => gravarRetrato(tx, exp, r.itens, pedido.itens), { maxWait: 15_000, timeout: 30_000 });
  await logRetrato(prisma, exp, r.itens, usuario, motivo);
  await expedicaoDoRestante(prisma, exp, usuario);
  return { ...r, gravou: true };
}

/**
 * Esta expedição ficou só com o bipado: o resto do pedido vira (ou entra na)
 * expedição aberta do pedido completo — o próximo parcial já nasce com o pedido
 * inteiro na tela. Falhar aqui não pode derrubar a NF/cobrança: só registra.
 */
async function expedicaoDoRestante(prisma: PrismaClient, exp: ExpBase, usuario: string) {
  if (!exp.pedidoId) return;
  try {
    const r = await garantirExpedicaoDoPedido(prisma, exp.pedidoId, exp.id);
    if (r.exp && r.juntou > 0) {
      await prisma.log.create({
        data: {
          usuario, acao: r.criou ? 'expedicao.restante.criada' : 'expedicao.restante.juntada',
          detalhe: `${exp.numero} saiu parcial: ${r.juntou} peça(s) que faltam do pedido ${r.criou ? 'abriram a' : 'entraram na'} ${r.exp.numero}`.slice(0, 500),
          entidade: 'Expedicao', entidadeId: String(r.exp.id),
        },
      }).catch(() => undefined);
    }
  } catch (e) {
    await prisma.log.create({
      data: { usuario, acao: 'expedicao.restante.falhou', detalhe: `${exp.numero}: ${(e as Error).message}`.slice(0, 500), entidade: 'Expedicao', entidadeId: String(exp.id) },
    }).catch(() => undefined);
  }
}

/** Texto único para quem tentou emitir/cobrar e esbarrou em pendência. */
export function mensagemPendencias(numero: string, pendencias: string[]): string {
  return `Não dá para saber o que a ${numero} leva: ${pendencias.join(' ')} `
    + 'Abra a emissão da NF-e desta expedição e use "Definir o que vai na nota".';
}
