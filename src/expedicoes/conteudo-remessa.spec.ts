/**
 * O QUE VAI DENTRO DA REMESSA, COM A GRADE.
 *
 * A declaração de conteúdo da EXP-0213 saiu dizendo só "50 peça(s) em 1
 * volume(s). Os itens desta expedição não foram detalhados no sistema" — e as
 * 50 etiquetas estavam bipadas na conferência (41 P, 1 G2, 8 G3). A expedição
 * tinha sido lançada pelo formulário manual, sem pedido e sem retrato de itens.
 *
 * Quem recebe a caixa confere por TAMANHO. O total sozinho não serve.
 */
import { agruparPorGrade, conteudoDaRemessa, itensComGrade, ordenarTamanhos } from './conteudo-remessa';
import { ExpBase, ItemPedidoBase } from './itens-expedicao';

type Unidade = { codigo: string; produtoId: number | null; descricao: string | null; cor: string | null; tamanho: string | null };

function banco(unidades: Unidade[] = [], produtos: Array<{ id: number; equivalenteId: number | null }> = []) {
  return {
    unidadeEstoque: {
      findMany: ({ where }: { where: { codigo: { in: string[] } } }) =>
        Promise.resolve(unidades.filter((u) => where.codigo.in.includes(u.codigo))),
    },
    produto: { findMany: () => Promise.resolve(produtos) },
  } as never;
}

const etiquetas = (prefixo: string, n: number, tamanho: string, base: Partial<Unidade> = {}): Unidade[] =>
  Array.from({ length: n }, (_, i) => ({
    codigo: `${prefixo}-${tamanho}-${i + 1}`, produtoId: 122, descricao: 'CONJUNTO PRIVATIVO - TECNICO ENFERMAGEM', cor: 'AZUL CLARO', tamanho, ...base,
  }));

const exp = (over: Partial<ExpBase> = {}): ExpBase => ({
  id: 246, numero: 'EXP-0213', pedidoId: null, pecas: 50, pecasConferidas: 50, itens: null, caixas: null, ...over,
});

describe('ordem dos tamanhos', () => {
  it('segue a escada da casa, e não a ordem em que foram bipados', () => {
    expect(ordenarTamanhos(['G3', 'G2', 'P'])).toEqual(['P', 'G2', 'G3']);
    expect(ordenarTamanhos(['gg', 'PP', 'G1', 'M'])).toEqual(['PP', 'M', 'GG', 'G1']);
  });

  it('numéricos em ordem crescente, o desconhecido depois, ÚNICO por último', () => {
    expect(ordenarTamanhos(['ÚNICO', '42', 'XG', '38', 'M', '40'])).toEqual(['M', '38', '40', '42', 'XG', 'ÚNICO']);
  });
});

describe('grade do que foi bipado', () => {
  it('junta as linhas por produto e cor, um tamanho por coluna', () => {
    const itens = agruparPorGrade([
      { produtoId: 122, descricao: 'CONJUNTO PRIVATIVO', cor: 'AZUL CLARO', tamanho: 'G3', qtd: 8 },
      { produtoId: 122, descricao: 'CONJUNTO PRIVATIVO', cor: 'AZUL CLARO', tamanho: 'G2', qtd: 1 },
      { produtoId: 122, descricao: 'CONJUNTO PRIVATIVO', cor: 'AZUL CLARO', tamanho: 'P', qtd: 41 },
    ]);
    expect(itens).toEqual([
      { produtoId: 122, descricao: 'CONJUNTO PRIVATIVO', cor: 'AZUL CLARO', grade: { G3: 8, G2: 1, P: 41 }, quantidade: 50 },
    ]);
  });

  it('cor diferente é outra linha; "G1 (FRISO VERMELHO)" conta como G1; sem tamanho vira ÚNICO', () => {
    const itens = agruparPorGrade([
      { produtoId: 9, descricao: 'JALECO', cor: 'BRANCO', tamanho: 'G1 (FRISO VERMELHO)', qtd: 2 },
      { produtoId: 9, descricao: 'JALECO', cor: 'BRANCO', tamanho: 'G1', qtd: 3 },
      { produtoId: 9, descricao: 'JALECO', cor: 'AZUL', tamanho: 'M', qtd: 4 },
      { produtoId: null, descricao: 'BONÉ', cor: null, tamanho: null, qtd: 6 },
      { produtoId: null, descricao: 'BONÉ', cor: null, tamanho: 'M', qtd: 0 }, // linha zerada não entra
    ]);
    expect(itens.map((i) => [i.descricao, i.cor, i.grade, i.quantidade])).toEqual([
      ['JALECO', 'BRANCO', { G1: 5 }, 5],
      ['JALECO', 'AZUL', { M: 4 }, 4],
      ['BONÉ', null, { 'ÚNICO': 6 }, 6],
    ]);
  });

  it('item do pedido/retrato: usa a grade; sem grade, a quantidade inteira em ÚNICO', () => {
    expect(itensComGrade([
      { produtoId: 1, descricao: 'POLO', cor: 'AZUL', quantidade: 30, grade: { p: 10, M: 20, G: 0 } },
      { produtoId: 2, descricao: 'CRACHÁ', cor: null, quantidade: 7, grade: null },
      { produtoId: 3, descricao: 'VAZIO', cor: null, quantidade: 0, grade: null },
    ])).toEqual([
      { produtoId: 1, descricao: 'POLO', cor: 'AZUL', grade: { P: 10, M: 20 }, quantidade: 30 },
      { produtoId: 2, descricao: 'CRACHÁ', cor: null, grade: { 'ÚNICO': 7 }, quantidade: 7 },
    ]);
  });
});

describe('de onde sai o conteúdo da remessa', () => {
  // O caso real: EXP-0213, sem pedido, sem retrato, 50 etiquetas bipadas em 1 caixa.
  it('expedição manual SEM pedido: a grade vem das etiquetas bipadas', async () => {
    const un = [...etiquetas('UN', 41, 'P'), ...etiquetas('UN', 1, 'G2'), ...etiquetas('UN', 8, 'G3')];
    const r = await conteudoDaRemessa(banco(un), exp({
      caixas: [{ numero: 1, tipo: 'caixa', pecas: 50, codigos: un.map((u) => u.codigo), conteudo: [] }],
    }), null);
    expect(r.origem).toBe('conferido');
    expect(r.total).toBe(50);
    expect(r.itens).toEqual([
      { produtoId: 122, descricao: 'CONJUNTO PRIVATIVO - TECNICO ENFERMAGEM', cor: 'AZUL CLARO', grade: { P: 41, G2: 1, G3: 8 }, quantidade: 50 },
    ]);
    expect(r.volumesMontados).toBe(1);
  });

  it('caixa montada à mão (sem etiqueta que resolva): vale o conteúdo descrito na caixa', async () => {
    const r = await conteudoDaRemessa(banco(), exp({
      pecas: 12, pecasConferidas: 12,
      caixas: [{ numero: 1, pecas: 12, codigos: [], conteudo: [
        { descricao: 'CAMISETA', cor: 'BRANCA', tamanho: 'M', qtd: 5 },
        { descricao: 'CAMISETA', cor: 'BRANCA', tamanho: 'G', qtd: 7 },
      ] }],
    }), null);
    expect(r.origem).toBe('conferido');
    expect(r.itens).toEqual([{ produtoId: null, descricao: 'CAMISETA', cor: 'BRANCA', grade: { M: 5, G: 7 }, quantidade: 12 }]);
  });

  it('com retrato, vale o retrato (o mesmo que a NF fatura) — e os volumes continuam descritos', async () => {
    const un = [...etiquetas('A', 2, 'P'), ...etiquetas('B', 3, 'M')];
    const r = await conteudoDaRemessa(banco(un), exp({
      pecas: 5,
      itens: [{ pedidoItemId: 1, produtoId: 122, descricao: 'CONJUNTO DO PEDIDO', cor: 'AZUL CLARO', quantidade: 5, valorUnit: 90, grade: { P: 2, M: 3 } }],
      caixas: [
        { numero: 1, tipo: 'caixa', pecas: 2, codigos: un.slice(0, 2).map((u) => u.codigo) },
        { numero: 2, tipo: 'fardo', pecas: 3, codigos: un.slice(2).map((u) => u.codigo) },
      ],
    }), null);
    expect(r.origem).toBe('retrato');
    expect(r.itens[0].descricao).toBe('CONJUNTO DO PEDIDO');
    expect(r.volumes.map((v) => [v.numero, v.tipo, v.itens[0].grade])).toEqual([[1, 'caixa', { P: 2 }], [2, 'fardo', { M: 3 }]]);
    expect(r.volumesMontados).toBe(2);
  });

  const itemPedido = (p: Partial<ItemPedidoBase> & { id: number }): ItemPedidoBase => ({
    produtoId: null, descricao: 'ITEM', cor: null, quantidade: 0, quantidadeExpedida: 0, valorUnit: 10, grade: null, gradeExpedida: null, ...p,
  });

  it('sem retrato, levando o pedido INTEIRO: vale a grade do pedido', async () => {
    const pedido = { numero: 'PV1', itens: [itemPedido({ id: 1, produtoId: 5, descricao: 'POLO', cor: 'AZUL', quantidade: 30, grade: { P: 10, M: 20 } })] };
    const r = await conteudoDaRemessa(banco(), exp({ pedidoId: 1, pecas: 30, pecasConferidas: 0 }), pedido);
    expect(r.origem).toBe('pedido');
    expect(r.itens).toEqual([{ produtoId: 5, descricao: 'POLO', cor: 'AZUL', grade: { P: 10, M: 20 }, quantidade: 30 }]);
  });

  // EXP-0198: 282 conferidas, 3 a mais do que o pedido tinha em aberto. A NF trava
  // (pendência) — mas a caixa leva as 282, e é isso que o papel tem de declarar.
  it('conferido que NÃO fecha com o pedido: declara o que está fisicamente nos volumes', async () => {
    const un = etiquetas('C', 5, 'G', { produtoId: 184, descricao: 'CALCA COLETOR', cor: 'VERDE BANDEIRA' });
    const pedido = { numero: 'PV115', itens: [itemPedido({ id: 837, produtoId: 184, descricao: 'CALCA', cor: 'VERDE BANDEIRA', quantidade: 100, grade: { G: 2, M: 98 } })] };
    const r = await conteudoDaRemessa(banco(un), exp({
      pedidoId: 134, pecas: 5, pecasConferidas: 5,
      caixas: [{ numero: 1, pecas: 5, codigos: un.map((u) => u.codigo) }],
    }), pedido);
    expect(r.origem).toBe('conferido');
    expect(r.itens).toEqual([{ produtoId: 184, descricao: 'CALCA COLETOR', cor: 'VERDE BANDEIRA', grade: { G: 5 }, quantidade: 5 }]);
  });

  it('sem retrato, sem pedido e sem bipagem: não inventa', async () => {
    const r = await conteudoDaRemessa(banco(), exp({ pecasConferidas: 0 }), null);
    expect(r).toEqual({ origem: 'nenhuma', itens: [], volumes: [], volumesMontados: 0, total: 0 });
  });
});
