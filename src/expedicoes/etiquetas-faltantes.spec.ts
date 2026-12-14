import { ExpedicoesService } from './expedicoes.service';

/**
 * Etiquetas por peça imprimem SÓ o que falta bipar: o já conferido não sai de novo,
 * peça já etiquetada (do pedido ou sem pedido) é reimpressa em vez de duplicada,
 * e só o resto vira peça nova reservada ao pedido.
 */
describe('expedição: etiquetas do que falta', () => {
  function montar(opts: { conteudo: Array<{ descricao: string; cor: string; tamanho: string; qtd: number }>; candidatas: Array<Record<string, unknown>>; despachado?: boolean }) {
    const criadas: Array<Record<string, unknown>> = [];
    const presas: number[] = [];
    const exp = {
      id: 250, numero: 'EXP-0217', clienteId: 9, pedidoId: 135, nf: null, pecas: 10, pecasConferidas: opts.conteudo.reduce((a, c) => a + c.qtd, 0),
      conferenciaStatus: opts.despachado ? 'despachado' : 'conferindo',
      itens: [{ produtoId: 184, descricao: 'CALCA TOTAL ELASTICO', cor: 'VERDE BANDEIRA', quantidade: 10, grade: { P: 3, M: 4, G: 3 } }],
      caixas: [{ numero: 1, pecas: opts.conteudo.reduce((a, c) => a + c.qtd, 0), conteudo: opts.conteudo }],
    };
    const tx = {
      unidadeEstoque: {
        updateMany: jest.fn(async ({ where }: { where: { id: { in: number[] } } }) => { presas.push(...where.id.in); return { count: where.id.in.length }; }),
        findFirst: jest.fn(async () => ({ codigo: 'UN-20261214-000100' })),
        createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => { criadas.push(...data); return { count: data.length }; }),
      },
    };
    const prisma = {
      expedicao: { findUnique: jest.fn(async () => exp) },
      cliente: { findUnique: jest.fn(async () => ({ id: 9, empresaId: 1, nome: 'SANEPAV' })) },
      pedido: { findUnique: jest.fn(async ({ select }: { select?: unknown }) => (select ? { instrucoesEntrega: null } : { id: 135, numero: 'PV116', itens: [], filial: { nome: 'HC' } })) },
      unidadeEstoque: { findMany: jest.fn(async () => opts.candidatas) },
      produto: { findMany: jest.fn(async () => [{ id: 184, codigo: 'PRD-CAL-0001', descricao: 'CALCA TOTAL ELASTICO C/ FX', codigosPorTamanho: null }]) },
      $transaction: jest.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    };
    const svc = new ExpedicoesService(prisma as never, {} as never, {} as never);
    return { svc, criadas, presas };
  }

  it('não reimprime o já bipado; reaproveita as etiquetadas; cria só o resto', async () => {
    const { svc, criadas, presas } = montar({
      conteudo: [{ descricao: 'CALCA TOTAL ELASTICO', cor: 'VERDE BANDEIRA', tamanho: 'M', qtd: 4 }], // M completo
      candidatas: [
        { id: 1, codigo: 'UN-A', produtoId: 184, cor: 'VERDE BANDEIRA', tamanho: 'G', pedidoId: 135 }, // já do pedido
        { id: 2, codigo: 'UN-B', produtoId: 184, cor: 'VERDE BANDEIRA', tamanho: 'G', pedidoId: null }, // sem pedido
        { id: 3, codigo: 'UN-C', produtoId: 184, cor: 'AZUL', tamanho: 'P', pedidoId: null }, // outra cor: não serve
      ],
    });
    const r = await svc.etiquetasUnitarias(250, 1, 'israel');
    expect(r.resumo).toMatchObject({ faltam: 6, jaBipadas: 4, reimpressas: 2, novas: 4 });
    expect(r.pecas.map((p) => p.tamanho).sort()).toEqual(['G', 'G', 'G', 'P', 'P', 'P']);
    expect(r.pecas.some((p) => p.tamanho === 'M')).toBe(false);
    expect(presas).toEqual([2]);
    expect(criadas).toHaveLength(4);
    expect(criadas.every((c) => c.status === 'reservado' && c.pedidoId === 135 && c.loteEntrada === 'ETQ-EXP-0217')).toBe(true);
    expect(criadas.map((c) => c.codigo)).toEqual(['UN-20261214-000101', 'UN-20261214-000102', 'UN-20261214-000103', 'UN-20261214-000104'].map((c) => c.replace('20261214', new Date().toISOString().slice(0, 10).replace(/-/g, ''))));
  });

  it('tudo bipado: avisa e não imprime nada', async () => {
    const { svc } = montar({ conteudo: [
      { descricao: 'CALCA TOTAL ELASTICO', cor: 'VERDE BANDEIRA', tamanho: 'P', qtd: 3 },
      { descricao: 'CALCA TOTAL ELASTICO', cor: 'VERDE BANDEIRA', tamanho: 'M', qtd: 4 },
      { descricao: 'CALCA TOTAL ELASTICO', cor: 'VERDE BANDEIRA', tamanho: 'G', qtd: 3 },
    ], candidatas: [] });
    await expect(svc.etiquetasUnitarias(250, 1)).rejects.toThrow('todas as peças já foram bipadas');
  });
});
