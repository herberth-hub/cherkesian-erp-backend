import { garantirItensDaExpedicao, resolverItensDaExpedicao } from './itens-expedicao';

/**
 * EXP-0217 / PV116: a expedição nasceu com o pedido inteiro, só parte foi bipada
 * e a NF saiu com tudo. Com conferência parcial a nota leva só o bipado e o
 * resto volta a "falta expedir" no pedido.
 */
describe('NF: conferência parcial vale o conferido', () => {
  const retrato = [
    { produtoId: 183, descricao: 'CAMISETA', cor: 'VERDE', quantidade: 6, valorUnit: 43, grade: { P: 2, M: 2, G: 2 } },
    { produtoId: 184, descricao: 'CALCA', cor: 'VERDE', quantidade: 6, valorUnit: 48, grade: { P: 2, M: 2, G: 2 } },
  ];
  const caixas = [{ numero: 1, pecas: 3, conteudo: [
    { descricao: 'CAMISETA', cor: 'VERDE', tamanho: 'M', qtd: 2 },
    { descricao: 'CALCA', cor: 'VERDE', tamanho: 'P', qtd: 1 },
  ] }];
  const pedItens = [
    { id: 838, produtoId: 183, descricao: 'CAMISETA', cor: 'VERDE', quantidade: 6, quantidadeExpedida: 6, valorUnit: 43, grade: { P: 2, M: 2, G: 2 }, gradeExpedida: { P: 2, M: 2, G: 2 } },
    { id: 839, produtoId: 184, descricao: 'CALCA', cor: 'VERDE', quantidade: 6, quantidadeExpedida: 6, valorUnit: 48, grade: { P: 2, M: 2, G: 2 }, gradeExpedida: { P: 2, M: 2, G: 2 } },
  ];
  function db() {
    const upd: Array<{ where: { id: number }; data: Record<string, unknown> }> = [];
    const expUpd: Array<Record<string, unknown>> = [];
    const d: Record<string, unknown> = {
      unidadeEstoque: { findMany: jest.fn(async () => []) },
      produto: { findMany: jest.fn(async () => []) },
      pedidoItem: { update: jest.fn(async (a: { where: { id: number }; data: Record<string, unknown> }) => { upd.push(a); return {}; }) },
      expedicao: { update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { expUpd.push(data); return {}; }) },
      log: { create: jest.fn(async () => ({})) },
      $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>): Promise<unknown> => fn(d)),
    };
    return { d, upd, expUpd };
  }
  const exp = (conferidas: number) => ({ id: 250, numero: 'EXP-0217', pedidoId: 135, pecas: 12, pecasConferidas: conferidas, itens: retrato, caixas });
  const pedido = { numero: 'PV116', itens: pedItens };

  it('parcial: a nota leva só o bipado', async () => {
    const r = await resolverItensDaExpedicao(db().d as never, exp(3), pedido as never);
    expect(r.origem).toBe('conferido-parcial');
    expect(r.itens).toEqual([
      expect.objectContaining({ descricao: 'CAMISETA', quantidade: 2, grade: { M: 2 } }),
      expect.objectContaining({ descricao: 'CALCA', quantidade: 1, grade: { P: 1 } }),
    ]);
  });

  it('ao emitir: grava o bipado e devolve o resto ao pedido', async () => {
    const { d, upd, expUpd } = db();
    const r = await garantirItensDaExpedicao(d as never, exp(3), pedido as never, 'admin', 'NF');
    expect(r.gravou).toBe(true);
    expect(expUpd[0]).toMatchObject({ pecas: 3, parcial: true });
    const cam = upd.find((u) => u.where.id === 838)!;
    expect(cam.data).toEqual({ quantidadeExpedida: 2, gradeExpedida: { P: 0, M: 2, G: 0 } });
    const cal = upd.find((u) => u.where.id === 839)!;
    expect(cal.data).toEqual({ quantidadeExpedida: 1, gradeExpedida: { P: 1, M: 0, G: 0 } });
  });

  it('conferência completa ou não iniciada: vale o retrato', async () => {
    expect((await resolverItensDaExpedicao(db().d as never, exp(12), pedido as never)).origem).toBe('retrato');
    expect((await resolverItensDaExpedicao(db().d as never, exp(0), pedido as never)).origem).toBe('retrato');
  });
});
