/**
 * CONJUNTO NA CONFERÊNCIA (PV284 Maxi, 29/12/2026).
 *
 * O pedido vende CONJUNTO (polo + calça) e a fábrica etiqueta PEÇA: a polo sai
 * de uma OP e a calça de outra, cada uma com a sua etiqueta. A conferência
 * casava a etiqueta pelo produto da linha e recusava as duas ("não faz parte
 * deste pedido"), porque nenhuma é o produto CONJUNTO.
 *
 * Aqui a peça é casada pelos COMPONENTES do conjunto, e o conjunto só conta
 * quando o par está completo no mesmo tamanho: bipou a polo, fica aguardando a
 * calça; bipou a calça, fecha 1 conjunto. A calça unissex que serve a dois
 * conjuntos (masculino e feminino) vai para o que tiver o par esperando.
 *
 * Função pura: recebe as linhas e TODAS as peças de conjunto já bipadas e
 * devolve quantos conjuntos elas formam. Recalcular do zero a cada bipe evita
 * guardar um contador que poderia divergir das etiquetas de verdade.
 */
export type LinhaConjunto = {
  idx: number;             // posição da linha no retrato da expedição
  cor: string | null;
  grade: Record<string, number>; // tamanho -> conjuntos; sem grade = { '*': quantidade }
  componentes: number[];   // produtoId (canônico) de cada peça do conjunto
};
export type PecaConjunto = { produtoId: number; cor: string | null; tamanho: string };

export type ResultadoConjuntos = {
  total: number;
  porLinha: Map<number, Record<string, number>>;
  /** Mensagem quando alguma peça passa do que o pedido pede (trava anti-excedente). */
  excesso: string | null;
};

export function montarConjuntos(
  linhas: LinhaConjunto[],
  pecas: PecaConjunto[],
  corCombina: (linha: string | null, peca: string | null) => boolean,
  nomeDoProduto: (produtoId: number) => string = (id) => `produto ${id}`,
): ResultadoConjuntos {
  const porLinha = new Map<number, Record<string, number>>();
  const chaveT = (l: LinhaConjunto, t: string) => (l.grade[t] != null ? t : l.grade['*'] != null ? '*' : null);

  // Quantas peças de cada componente, por tamanho, para cada cor de linha.
  // Uma peça entra no "estoque bipado" da linha se a cor combinar.
  const tamanhos = [...new Set(pecas.map((p) => p.tamanho))];
  let total = 0;
  for (const t of tamanhos) {
    // Peças deste tamanho por produto (a cor é conferida linha a linha).
    const doTam = pecas.filter((p) => p.tamanho === t);
    const sobra = doTam.map((p) => ({ ...p, usada: false }));
    for (const l of linhas) {
      const k = chaveT(l, t);
      if (k == null) continue;
      const cabe = Math.max(0, Number(l.grade[k] ?? 0) - Number(porLinha.get(l.idx)?.[k] ?? 0));
      if (cabe <= 0) continue;
      // Pares possíveis = o menor número de peças livres entre os componentes.
      const livres = l.componentes.map((c) => sobra.filter((p) => !p.usada && p.produtoId === c && corCombina(l.cor, p.cor)));
      const pares = Math.min(cabe, ...livres.map((x) => x.length));
      if (pares <= 0) continue;
      for (const lista of livres) lista.slice(0, pares).forEach((p) => { p.usada = true; });
      const g = porLinha.get(l.idx) ?? {};
      g[k] = Number(g[k] ?? 0) + pares;
      porLinha.set(l.idx, g);
      total += pares;
    }
  }

  // TRAVA: peça de um componente além do que as linhas que o usam pedem naquele
  // tamanho. Ex.: 19 polos femininas G2 num pedido de 14 conjuntos G2.
  let excesso: string | null = null;
  const contagem = new Map<string, { produtoId: number; tamanho: string; n: number; cor: string | null }>();
  for (const p of pecas) {
    const k = `${p.produtoId}|${p.tamanho}|${p.cor ?? ''}`;
    const c = contagem.get(k) ?? { produtoId: p.produtoId, tamanho: p.tamanho, n: 0, cor: p.cor };
    c.n += 1; contagem.set(k, c);
  }
  for (const c of contagem.values()) {
    const teto = linhas
      .filter((l) => l.componentes.includes(c.produtoId) && corCombina(l.cor, c.cor))
      .reduce((s, l) => { const k = chaveT(l, c.tamanho); return s + (k == null ? 0 : Number(l.grade[k] ?? 0)); }, 0);
    if (c.n > teto) {
      excesso = teto <= 0
        ? `${nomeDoProduto(c.produtoId)} tamanho ${c.tamanho || '(sem tamanho)'} não faz parte dos conjuntos desta expedição.`
        : `${nomeDoProduto(c.produtoId)} tamanho ${c.tamanho}: esta expedição leva ${teto} conjunto(s) nesse tamanho — já há ${c.n - 1} peça(s) bipada(s).`;
      break;
    }
  }
  return { total, porLinha, excesso };
}

/** Linha que ganhou (ou perdeu) um conjunto entre duas contagens. */
export function linhaQueMudou(antes: ResultadoConjuntos, depois: ResultadoConjuntos): { idx: number; tamanho: string } | null {
  const idxs = new Set([...antes.porLinha.keys(), ...depois.porLinha.keys()]);
  for (const i of idxs) {
    const a = antes.porLinha.get(i) ?? {}, d = depois.porLinha.get(i) ?? {};
    for (const t of new Set([...Object.keys(a), ...Object.keys(d)])) {
      if (Number(a[t] ?? 0) !== Number(d[t] ?? 0)) return { idx: i, tamanho: t };
    }
  }
  return null;
}
