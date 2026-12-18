/**
 * Devolução do pedido-FILHO (PVxxx-N) ao pedido-PAI quando a NF que o criou é excluída.
 *
 * O caminho normal lê o retrato da expedição (que guarda o pedidoItemId exato).
 * Mas, se a expedição foi ESTORNADA antes de a NF ser excluída, o retrato já
 * não existe — e o pai ficava sem as peças: no PV222 (18/12/2026) a NF recusada
 * foi excluída 4 min depois do estorno e 46 das 80 peças sumiram do pedido.
 *
 * Aqui a fonte é o próprio filho, que é exatamente o que foi abatido do pai.
 * O filho não guarda o id do item de origem, então casa por produto + cor +
 * preço (como o desmembramento faz) e, havendo mais de um item igual no pai
 * (ex.: mesmo suéter em duas linhas, uma M/G e outra G1), escolhe o que já tem
 * os tamanhos do filho na grade.
 */
export type ItemBase = {
  id: number;
  produtoId: number | null;
  cor: string | null;
  valorUnit: unknown;
  quantidade: number;
  grade: unknown;
};

export type Devolucao = { paiItemId: number; quantidade: number; grade: Record<string, number> | null };

const chaves = (g: unknown) => Object.keys((g as Record<string, number> | null) ?? {});

export function devolucaoPeloFilho(filhoItens: ItemBase[], paiItens: ItemBase[]): Devolucao[] {
  const out: Devolucao[] = [];
  const usados = new Set<number>();
  for (const f of filhoItens) {
    const cands = paiItens.filter(
      (p) => p.produtoId === f.produtoId && (p.cor ?? null) === (f.cor ?? null) && Number(p.valorUnit) === Number(f.valorUnit),
    );
    if (!cands.length) continue;
    const tamF = chaves(f.grade);
    const cobre = (p: ItemBase) => tamF.length > 0 && tamF.every((t) => chaves(p.grade).includes(t));
    const alvo =
      cands.find((p) => cobre(p) && !usados.has(p.id)) ??
      cands.find((p) => cobre(p)) ??
      cands.find((p) => !usados.has(p.id)) ??
      cands[0];
    usados.add(alvo.id);
    const g = f.grade as Record<string, number> | null;
    out.push({ paiItemId: alvo.id, quantidade: Number(f.quantidade) || 0, grade: g && Object.keys(g).length ? { ...g } : null });
  }
  return out;
}
