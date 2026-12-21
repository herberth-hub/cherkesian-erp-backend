import { ExpedicoesService } from './expedicoes.service';
import { garantirExpedicaoDoPedido, saldoDoPedido, somarAoRetrato } from './expedicao-unica';

/**
 * UMA expedição aberta por pedido, com o pedido completo (Herberth, 21/12/2026).
 * O PV237 tinha cinco expedições de uma peça cada (uma por OP) e as etiquetas
 * master se misturaram nos pacotes. Banco FALSO.
 */
type ItemT = { id: number; produtoId: number; descricao: string; cor: string; quantidade: number; quantidadeExpedida: number; valorUnit: number; grade: Record<string, number> | null; gradeExpedida: Record<string, number> | null };
const ITENS: ItemT[] = [
  { id: 1451, produtoId: 127, descricao: 'JALECO', cor: 'BRANCO', quantidade: 85, quantidadeExpedida: 0, valorUnit: 50, grade: { PP: 25, P: 20, M: 15, G: 15, GG: 10 }, gradeExpedida: null },
  { id: 1452, produtoId: 127, descricao: 'JALECO', cor: 'BRANCO', quantidade: 20, quantidadeExpedida: 0, valorUnit: 50, grade: { G1: 10, G2: 5, G3: 5 }, gradeExpedida: null },
  { id: 1454, produtoId: 126, descricao: 'COLETE', cor: 'VERDE', quantidade: 40, quantidadeExpedida: 0, valorUnit: 20, grade: null, gradeExpedida: null },
];

type Exp = Record<string, unknown> & { id: number; numero: string };

function montar(opts: { abertas?: Exp[]; comNota?: number[]; itens?: ItemT[]; op?: Record<string, unknown> } = {}) {
  const criadas: Array<Record<string, unknown>> = [];
  const atualizadas: Array<{ id: number; data: Record<string, unknown> }> = [];
  const itemUpd: Array<Record<string, unknown>> = [];
  const itens = opts.itens ?? ITENS;
  const abertas = opts.abertas ?? [];
  const db: Record<string, unknown> = {
    expedicao: {
      findMany: jest.fn(async (a: { where?: { pedidoId?: number; id?: { not: number } } }) => {
        if (!a?.where?.pedidoId) return [{ numero: 'EXP-0240' }, ...abertas.map((e) => ({ numero: e.numero }))];
        return abertas.filter((e) => !a.where?.id || e.id !== a.where.id.not);
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { criadas.push(data); return { id: 999, ...data }; }),
      update: jest.fn(async ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => {
        atualizadas.push({ id: where.id, data });
        return { ...abertas.find((e) => e.id === where.id), ...data };
      }),
    },
    notaFiscal: { findMany: jest.fn(async () => (opts.comNota ?? []).map((expedicaoId) => ({ expedicaoId }))) },
    pedidoItem: {
      update: jest.fn(async (a: Record<string, unknown>) => { itemUpd.push(a); return {}; }),
      findMany: jest.fn(async () => itens.map((i) => ({ quantidade: i.quantidade, quantidadeExpedida: i.quantidade }))),
    },
    pedido: {
      findUnique: jest.fn(async () => ({ id: 311, numero: 'PV227', empresaId: 1, etapa: 'parcial', clienteId: 5, itens, cliente: { logradouro: 'Rua X', cidadeUf: 'São Paulo/SP', municipio: null, uf: null, cep: '01000-000' } })),
      update: jest.fn(async () => ({})),
    },
    oP: { findUnique: jest.fn(async () => opts.op ?? { numero: 'OP-0257', pedidoId: 311 }) },
    log: { create: jest.fn(async () => ({})) },
  };
  db.$transaction = jest.fn(async (fn: (t: unknown) => unknown) => fn(db));
  const svc = new ExpedicoesService(db as never, {} as never, {} as never);
  return { svc, db, criadas, atualizadas, itemUpd };
}

describe('expedição única por pedido', () => {
  it('OP etiquetada sem expedição aberta: nasce UMA com o pedido completo (não só as peças da OP)', async () => {
    const { svc, criadas, itemUpd } = montar();
    const e = await svc.criarDaOp(564, { G1: 10, G2: 5 }, 1);
    expect(e.numero).toBe('EXP-0241');
    expect(criadas).toHaveLength(1);
    expect(criadas[0]).toMatchObject({ pedidoId: 311, pecas: 145, parcial: false });
    const linhas = criadas[0].itens as Array<Record<string, unknown>>;
    expect(linhas.map((l) => l.pedidoItemId)).toEqual([1451, 1452, 1454]);
    expect(linhas[1]).toMatchObject({ quantidade: 20, grade: { G1: 10, G2: 5, G3: 5 } });
    expect(itemUpd).toHaveLength(3);
  });

  it('já existe expedição aberta: o saldo entra nela e nenhuma nova é criada', async () => {
    const aberta: Exp = {
      id: 50, numero: 'EXP-0235', pedidoId: 311, pecas: 15, pecasConferidas: 15, conferenciaStatus: 'conferida',
      itens: [{ pedidoItemId: 1452, produtoId: 127, descricao: 'JALECO', cor: 'BRANCO', quantidade: 15, valorUnit: 50, grade: { G1: 10, G2: 5 } }],
    };
    const itens = [ITENS[0], { ...ITENS[1], quantidadeExpedida: 15, gradeExpedida: { G1: 10, G2: 5 } }, ITENS[2]];
    const { svc, criadas, atualizadas } = montar({ abertas: [aberta], itens });
    const e = await svc.criarDaOp(564, { G3: 5 }, 1);
    expect(criadas).toHaveLength(0);
    expect(e.numero).toBe('EXP-0235');
    const upd = atualizadas[0];
    expect(upd.id).toBe(50);
    expect(upd.data).toMatchObject({ pecas: 145, parcial: false, conferenciaStatus: 'conferindo', conferidoEm: null });
    const jaleco = (upd.data.itens as Array<Record<string, unknown>>).find((l) => l.pedidoItemId === 1452);
    expect(jaleco).toMatchObject({ quantidade: 20, grade: { G1: 10, G2: 5, G3: 5 } });
  });

  it('"Expedir" de novo com tudo já na expedição aberta: devolve a mesma, sem duplicar', async () => {
    const aberta: Exp = { id: 50, numero: 'EXP-0235', pedidoId: 311, pecas: 145, pecasConferidas: 0, conferenciaStatus: 'pendente', itens: [] };
    const itens = ITENS.map((i) => ({ ...i, quantidadeExpedida: i.quantidade, gradeExpedida: i.grade }));
    const { svc, criadas, atualizadas } = montar({ abertas: [aberta], itens });
    const e = await svc.criarDoPedido(311, 1);
    expect(e.numero).toBe('EXP-0235');
    expect(criadas).toHaveLength(0);
    expect(atualizadas).toHaveLength(0);
  });

  it('"Expedição parcial" também vai para a expedição única', async () => {
    const { svc, criadas } = montar();
    await svc.criarParcial(311, { itens: [{ pedidoItemId: 1452, grade: { G1: 1 } }] }, 1);
    expect(criadas).toHaveLength(1);
    expect(criadas[0]).toMatchObject({ pecas: 145, parcial: false });
  });

  it('expedição com NF não conta como aberta: o restante abre outra', async () => {
    const comNf: Exp = { id: 50, numero: 'EXP-0235', pedidoId: 311, pecas: 15, pecasConferidas: 15, conferenciaStatus: 'conferida', itens: [] };
    const { db, criadas } = montar({ abertas: [comNf], comNota: [50] });
    const r = await garantirExpedicaoDoPedido(db as never, 311);
    expect(r.criou).toBe(true);
    expect(criadas).toHaveLength(1);
  });

  it('depois da NF parcial, a própria expedição faturada é ignorada e o restante vira a nova', async () => {
    const faturando: Exp = { id: 50, numero: 'EXP-0235', pedidoId: 311, pecas: 3, pecasConferidas: 3, conferenciaStatus: 'conferida', itens: [] };
    const itens = [{ ...ITENS[1], quantidadeExpedida: 3, gradeExpedida: { G1: 3 } }];
    const { db, criadas } = montar({ abertas: [faturando], itens });
    const r = await garantirExpedicaoDoPedido(db as never, 311, 50);
    expect(r.criou).toBe(true);
    expect(criadas[0]).toMatchObject({ pecas: 17 });
    expect((criadas[0].itens as Array<Record<string, unknown>>)[0]).toMatchObject({ grade: { G1: 7, G2: 5, G3: 5 } });
  });

  it('OP avulsa (sem pedido) não vira expedição', async () => {
    const { svc } = montar({ op: { numero: 'OP-0300', pedidoId: null } });
    await expect(svc.criarDaOp(600, { M: 2 }, 1)).rejects.toThrow(/não é de pedido/);
  });
});

describe('saldo e retrato', () => {
  it('saldo respeita o já expedido por tamanho', () => {
    const s = saldoDoPedido([{ ...ITENS[1], quantidadeExpedida: 12, gradeExpedida: { G1: 10, G2: 2 } }]);
    expect(s[0]).toMatchObject({ qtd: 8, gradeShip: { G2: 3, G3: 5 } });
  });
  it('somar ao retrato junta na linha do mesmo item do pedido', () => {
    const r = somarAoRetrato([{ pedidoItemId: 1452, quantidade: 2, grade: { G1: 2 } }], [{ item: ITENS[1], qtd: 3, gradeShip: { G1: 1, G2: 2 } }]);
    expect(r).toEqual([{ pedidoItemId: 1452, quantidade: 5, grade: { G1: 3, G2: 2 } }]);
  });
});
