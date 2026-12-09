import { casarConferidoComPedido, corCombina, normTamanho, residualDoItem, ItemPedidoBase, LinhaConferida } from './itens-expedicao';

const item = (p: Partial<ItemPedidoBase> & { id: number }): ItemPedidoBase => ({
  produtoId: null, descricao: 'ITEM', cor: null, quantidade: 0, quantidadeExpedida: 0, valorUnit: 10, grade: null, gradeExpedida: null, ...p,
});
const conf = (p: Partial<LinhaConferida>): LinhaConferida => ({ produtoId: null, descricao: 'ITEM', cor: null, tamanho: null, qtd: 1, ...p });

describe('itens da expedição — o que vai na nota', () => {
  it('normaliza tamanho e cor como a conferência', () => {
    expect(normTamanho('G1 (FRISO VERMELHO)')).toBe('G1');
    expect(corCombina('9158 Cinza Chumbo', '9158 CINZA CHUMBO LOTE: x')).toBe(true);
    expect(corCombina('VERDE BANDEIRA', 'Verde Bandeira')).toBe(true);
    expect(corCombina('CINZA', 'VERDE')).toBe(false);
  });

  it('residual desconta o que outras expedições já levaram', () => {
    const r = residualDoItem(item({ id: 1, quantidade: 30, grade: { P: 10, M: 20 }, gradeExpedida: { M: 5 } }));
    expect(r).toEqual({ porTamanho: { P: 10, M: 15 }, total: 25 });
    expect(residualDoItem(item({ id: 2, quantidade: 8, quantidadeExpedida: 3 })).total).toBe(5);
  });

  // O caso da EXP-0198: 282 calças conferidas de um pedido de 800 (camiseta + calça).
  it('fatura SÓ o conferido, pelo produto da etiqueta, com a grade bipada', () => {
    const pedido = [
      item({ id: 836, produtoId: 183, descricao: 'CAMISETA GOLA CARECA M.L COLETOR', cor: 'VERDE BANDEIRA', quantidade: 400, grade: { G: 100, M: 150, P: 100, GG: 50 }, valorUnit: 43 }),
      item({ id: 837, produtoId: 184, descricao: 'CALCA TOTAL ELASTICO', cor: 'VERDE BANDEIRA', quantidade: 400, grade: { G: 100, M: 150, P: 100, GG: 50 }, valorUnit: 48 }),
    ];
    // A etiqueta tem descrição diferente da do pedido — casa pelo produto.
    const etiqueta = { produtoId: 184, descricao: 'CALCA TOTAL ELASTICO C/ FX REFLETIVA - COLETOR', cor: 'VERDE BANDEIRA' };
    const r = casarConferidoComPedido([
      conf({ ...etiqueta, tamanho: 'M', qtd: 88 }), conf({ ...etiqueta, tamanho: 'P', qtd: 48 }),
      conf({ ...etiqueta, tamanho: 'G', qtd: 100 }), conf({ ...etiqueta, tamanho: 'GG', qtd: 43 }),
    ], pedido);
    expect(r.pendencias).toEqual([]);
    expect(r.itens).toEqual([
      { pedidoItemId: 837, produtoId: 184, descricao: 'CALCA TOTAL ELASTICO', cor: 'VERDE BANDEIRA', quantidade: 279, valorUnit: 48, grade: { M: 88, P: 48, G: 100, GG: 43 } },
    ]);
  });

  it('conferido ACIMA do pedido vira pendência — não some nem fatura a mais calado', () => {
    const pedido = [item({ id: 837, produtoId: 184, descricao: 'CALCA', quantidade: 100, grade: { G: 100 } })];
    const r = casarConferidoComPedido([conf({ produtoId: 184, descricao: 'CALCA', tamanho: 'G', qtd: 103 })], pedido);
    expect(r.itens[0].quantidade).toBe(100);
    expect(r.pendencias).toHaveLength(1);
    expect(r.pendencias[0]).toContain('3 a mais');
  });

  // O caso da EXP-0212: bipou CONJUNTO num pedido que tem camisa e calça separadas.
  it('peça que não é item do pedido vira pendência (nunca "fatura o pedido inteiro")', () => {
    const pedido = [
      item({ id: 1594, produtoId: 73, descricao: 'Calça Cós Elástico Total', cor: 'VERDE MUSGO', quantidade: 122, grade: { G1: 90, G2: 16, G5: 16 } }),
      item({ id: 1595, produtoId: 72, descricao: 'Camisa Gola Padre', cor: 'VERDE MUSGO', quantidade: 122, grade: { G1: 90, G2: 16, G5: 16 } }),
    ];
    const r = casarConferidoComPedido([conf({ produtoId: 71, descricao: 'Conjunto Higiene/Limpeza', cor: 'Verde Musgo', tamanho: 'G5', qtd: 15 })], pedido);
    expect(r.itens).toEqual([]);
    expect(r.pendencias[0]).toContain('não corresponde a nenhum item do pedido');
  });

  it('casa produto equivalente e respeita a cor', () => {
    const pedido = [
      item({ id: 1, produtoId: 4, descricao: 'CALÇA', cor: '9158 Cinza', quantidade: 5 }),
      item({ id: 2, produtoId: 4, descricao: 'CALÇA', cor: '2187 Verde', quantidade: 5 }),
    ];
    const canon = (id: number | null) => (id === 3 ? 4 : id);
    const r = casarConferidoComPedido([conf({ produtoId: 3, descricao: 'CALÇA ANTIGA', cor: '2187 VERDE LOTE: 9', qtd: 2 })], pedido, canon);
    expect(r.pendencias).toEqual([]);
    expect(r.itens).toEqual([{ pedidoItemId: 2, produtoId: 4, descricao: 'CALÇA', cor: '2187 Verde', quantidade: 2, valorUnit: 10, grade: null }]);
  });

  it('sem produto na etiqueta (kit/caixa montada), casa pela descrição idêntica', () => {
    const pedido = [item({ id: 9, descricao: 'Jaleco Branco', quantidade: 10, grade: { M: 10 }, gradeExpedida: { M: 4 } })];
    const ok = casarConferidoComPedido([conf({ descricao: 'JALECO BRANCO', tamanho: 'M', qtd: 6 })], pedido);
    expect(ok.pendencias).toEqual([]);
    expect(ok.itens[0].grade).toEqual({ M: 6 });
    const semTam = casarConferidoComPedido([conf({ descricao: 'JALECO BRANCO', tamanho: 'GG', qtd: 1 })], pedido);
    expect(semTam.pendencias[0]).toContain('não tem o tamanho GG');
  });
});
