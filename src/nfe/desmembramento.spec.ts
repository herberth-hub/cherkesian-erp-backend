import { devolucaoPeloFilho, ItemBase } from './desmembramento';

const item = (id: number, grade: Record<string, number> | null, quantidade = 0, extra: Partial<ItemBase> = {}): ItemBase => ({
  id, produtoId: 337, cor: 'AZUL MARINHO', valorUnit: '73', quantidade, grade, ...extra,
});

describe('devolucaoPeloFilho (NF excluída depois do estorno da expedição)', () => {
  it('PV222: dois itens iguais no pai — cada parte do filho volta ao item que tem aqueles tamanhos', () => {
    const pai = [item(1581, { P: 0, M: 25, G: 0, GG: 0 }, 25), item(1582, { G1: 9 }, 9)];
    const filho = [item(9001, { P: 10, G: 25, GG: 10 }, 45), item(9002, { G1: 1 }, 1)];
    expect(devolucaoPeloFilho(filho, pai)).toEqual([
      { paiItemId: 1581, quantidade: 45, grade: { P: 10, G: 25, GG: 10 } },
      { paiItemId: 1582, quantidade: 1, grade: { G1: 1 } },
    ]);
  });

  it('não devolve para item de outro produto, cor ou preço', () => {
    const pai = [item(1, { M: 5 }, 5, { cor: 'PRETO' }), item(2, { M: 5 }, 5, { valorUnit: '80' })];
    expect(devolucaoPeloFilho([item(3, { M: 2 }, 2)], pai)).toEqual([]);
  });

  it('item sem grade volta só a quantidade', () => {
    const pai = [item(1, null, 10)];
    expect(devolucaoPeloFilho([item(2, null, 4)], pai)).toEqual([{ paiItemId: 1, quantidade: 4, grade: null }]);
  });
});
