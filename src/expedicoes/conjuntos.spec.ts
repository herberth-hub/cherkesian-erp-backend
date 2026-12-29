import { LinhaConjunto, PecaConjunto, linhaQueMudou, montarConjuntos } from './conjuntos';

/**
 * PV284 (Maxi Service): o pedido vende CONJUNTO polo + calça e a fábrica
 * etiqueta peça. Polo masculina = 404, polo feminina = 405, calça unissex = 399
 * (a mesma calça serve aos dois conjuntos).
 */
const linhas: LinhaConjunto[] = [
  { idx: 0, cor: 'PRETO', grade: { G1: 4, G2: 14 }, componentes: [405, 399] },               // fem G1/G2
  { idx: 1, cor: 'PRETO', grade: { G1: 4, G2: 12 }, componentes: [404, 399] },               // masc G1/G2
  { idx: 3, cor: 'PRETO', grade: { G: 8, M: 10, P: 4, GG: 8 }, componentes: [404, 399] },    // masc G..GG
];
const cor = () => true;
const pecas = (produtoId: number, tamanho: string, n: number): PecaConjunto[] => Array.from({ length: n }, () => ({ produtoId, cor: 'PRETO', tamanho }));

describe('conjunto na conferência', () => {
  it('a polo sozinha não fecha conjunto; com a calça, fecha', () => {
    expect(montarConjuntos(linhas, pecas(404, 'G', 1), cor).total).toBe(0);
    const r = montarConjuntos(linhas, [...pecas(404, 'G', 1), ...pecas(399, 'G', 1)], cor);
    expect(r.total).toBe(1);
    expect(r.porLinha.get(3)).toEqual({ G: 1 });
  });

  it('a calça unissex vai para o conjunto que tem a polo esperando', () => {
    // 18 polos femininas G1/G2 + 16 calças G1/G2 e nenhuma polo masculina G1/G2.
    const r = montarConjuntos(linhas, [...pecas(405, 'G1', 4), ...pecas(405, 'G2', 14), ...pecas(399, 'G1', 4), ...pecas(399, 'G2', 12)], cor);
    expect(r.total).toBe(16);
    expect(r.porLinha.get(0)).toEqual({ G1: 4, G2: 12 });
    expect(r.porLinha.get(1)).toBeUndefined();
    expect(r.excesso).toBeNull();
  });

  it('os 30 conjuntos masculinos completos contam 30', () => {
    const tudo = (['G', 'M', 'P', 'GG'] as const).flatMap((t) => {
      const n = { G: 8, M: 10, P: 4, GG: 8 }[t];
      return [...pecas(404, t, n), ...pecas(399, t, n)];
    });
    expect(montarConjuntos(linhas, tudo, cor).total).toBe(30);
  });

  it('trava a peça que passa do que a expedição leva', () => {
    const r = montarConjuntos(linhas, pecas(405, 'G2', 15), cor, () => 'Polo feminina');
    expect(r.excesso).toMatch(/Polo feminina tamanho G2: esta expedição leva 14/);
    expect(montarConjuntos(linhas, pecas(405, 'XG', 1), cor, () => 'Polo feminina').excesso).toMatch(/não faz parte/);
  });

  it('aponta qual linha ganhou o conjunto', () => {
    const antes = montarConjuntos(linhas, pecas(404, 'M', 1), cor);
    const depois = montarConjuntos(linhas, [...pecas(404, 'M', 1), ...pecas(399, 'M', 1)], cor);
    expect(linhaQueMudou(antes, depois)).toEqual({ idx: 3, tamanho: 'M' });
  });
});
