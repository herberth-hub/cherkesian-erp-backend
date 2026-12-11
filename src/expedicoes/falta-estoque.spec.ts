import { calcularFaltas, GrupoUnidades } from './falta-estoque';

const canon = (p: number | null | undefined) => (p == null ? null : p);
const g = (x: Partial<GrupoUnidades>): GrupoUnidades => ({ produtoId: 1, cor: null, tamanho: null, status: 'em_estoque', pedidoId: null, expedicaoId: null, n: 1, ...x });

describe('falta no estoque das ordens de expedição', () => {
  it('caso PV210: 90 brancos bipados, 23 no estoque, nenhum preto → faltam 37 brancos e 150 pretos', () => {
    const r = calcularFaltas(
      [{ id: 248, pedidoId: 285, enviadaEm: new Date('2026-12-10'), itens: [
        { produtoId: 259, descricao: 'AVENTAL BRANCO', cor: 'BRANCO', quantidade: 150, grade: { UNICO: 150 } },
        { produtoId: 261, descricao: 'AVENTAL PRETO', cor: 'PRETO', quantidade: 150, grade: { UNICO: 150 } },
      ] }],
      [
        g({ produtoId: 259, cor: 'BRANCO', tamanho: 'UNICO', status: 'despachado', pedidoId: 285, expedicaoId: 248, n: 90 }),
        g({ produtoId: 259, cor: 'BRANCO', tamanho: 'UNICO', n: 23 }),
        g({ produtoId: 259, cor: 'BRANCO', tamanho: 'UNICO', status: 'reservado', n: 1 }), // reservado sem dono: não conta
      ],
      canon,
    ).get(248)!;
    expect(r.faltaBipar).toBe(210);
    expect(r.pecas).toBe(187);
    expect(r.linhas).toEqual([
      { descricao: 'AVENTAL BRANCO', cor: 'BRANCO', tamanho: 'UNICO', falta: 37 },
      { descricao: 'AVENTAL PRETO', cor: 'PRETO', tamanho: 'UNICO', falta: 150 },
    ]);
  });

  it('a mesma peça não serve a duas ordens: a mais antiga leva primeiro', () => {
    const itens = [{ produtoId: 1, descricao: 'POLO', cor: 'AZUL', grade: { M: 5 } }];
    const f = calcularFaltas(
      [
        { id: 2, pedidoId: 20, enviadaEm: new Date('2026-12-02'), itens },
        { id: 1, pedidoId: 10, enviadaEm: new Date('2026-12-01'), itens },
      ],
      [g({ cor: 'AZUL', tamanho: 'M', n: 7 })],
      canon,
    );
    expect(f.get(1)!.pecas).toBe(0);
    expect(f.get(2)!.pecas).toBe(3);
  });

  it('reservado para o próprio pedido conta; para outro pedido não', () => {
    const f = calcularFaltas(
      [{ id: 1, pedidoId: 10, enviadaEm: new Date(), itens: [{ produtoId: 1, cor: 'AZUL', grade: { G: 4 } }] }],
      [g({ cor: 'AZUL', tamanho: 'G', status: 'reservado', pedidoId: 10, n: 3 }), g({ cor: 'AZUL', tamanho: 'G', status: 'reservado', pedidoId: 99, n: 9 })],
      canon,
    );
    expect(f.get(1)!.pecas).toBe(1);
  });

  it('tamanho e cor precisam casar; linha sem produto não entra na conta', () => {
    const f = calcularFaltas(
      [{ id: 1, pedidoId: null, enviadaEm: new Date(), itens: [
        { produtoId: 1, cor: 'PRETO', grade: { GG: 2 } },
        { produtoId: null, descricao: 'BRINDE', quantidade: 10 },
      ] }],
      [g({ cor: 'PRETO', tamanho: 'G', n: 5 }), g({ cor: 'AZUL', tamanho: 'GG', n: 5 }), g({ cor: 'PRETO LOTE 3', tamanho: 'GG (FRISO)', n: 1 })],
      canon,
    ).get(1)!;
    expect(f.pecas).toBe(1);
    expect(f.semVinculo).toBe(true);
  });
});
