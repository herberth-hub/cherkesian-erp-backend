/**
 * Acha a linha do pedido a que uma peça bipada pertence.
 *
 * Com produto cadastrado, casa pelo produto (ou pelo equivalente) e pela cor.
 * Sem produto (pedido de texto livre, itens com `produtoId` nulo), casa pela
 * DESCRIÇÃO + cor. Antes, `null === null` fazia qualquer peça sem produto cair
 * na PRIMEIRA linha do pedido: na EXP-0242 (PV205) o jaleco BRANCO PP virava o
 * jaleco CINZA, e a trava acusava "Cinza não tem PP neste pedido".
 */
export type LinhaSnap = { produtoId: number | null; descricao?: string; cor: string | null };
export type PecaBipada = { produtoId: number | null; descricao?: string | null; cor: string | null };

const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase().replace(/\s+/g, ' ');

export function casarLinhaDaPeca<T extends LinhaSnap>(
  itens: T[],
  un: PecaBipada,
  canon: (pid: number | null | undefined) => number | null,
  corCombina: (a: string | null | undefined, b: string | null | undefined) => boolean,
): T | undefined {
  if (un.produtoId != null) {
    const porProduto = itens.find((it) => it.produtoId != null && canon(it.produtoId) === canon(un.produtoId) && corCombina(it.cor, un.cor));
    if (porProduto) return porProduto;
  }
  const d = norm(un.descricao);
  if (!d) return undefined;
  return itens.find((it) => it.produtoId == null && norm(it.descricao) === d && corCombina(it.cor, un.cor));
}
