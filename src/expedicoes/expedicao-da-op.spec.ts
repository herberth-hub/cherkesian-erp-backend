import { ExpedicoesService } from './expedicoes.service';

/**
 * Etiquetou com destino EXPEDIÇÃO → a ordem nasce na hora, só com essas peças
 * (Herberth, 15/12/2026: OP-0257 do PV227 "ia para a expedição" e não aparecia
 * no painel do Adriano). Banco FALSO.
 */
const ITENS = [
  { id: 1451, produtoId: 127, descricao: 'JALECO', cor: 'BRANCO', quantidade: 85, quantidadeExpedida: 0, valorUnit: 50, grade: { PP: 25, P: 20, M: 15, G: 15, GG: 10 }, gradeExpedida: null },
  { id: 1452, produtoId: 127, descricao: 'JALECO', cor: 'BRANCO', quantidade: 20, quantidadeExpedida: 0, valorUnit: 50, grade: { G1: 10, G2: 5, G3: 5 }, gradeExpedida: null },
  { id: 1454, produtoId: 126, descricao: 'COLETE', cor: 'VERDE', quantidade: 40, quantidadeExpedida: 0, valorUnit: 20, grade: { UNICO: 40 }, gradeExpedida: null },
];

function montar(op: Record<string, unknown> = { numero: 'OP-0257', pedidoId: 311, produtoId: 127, cor: 'Branco' }) {
  const criadas: Array<Record<string, unknown>> = [];
  const itemUpd: Array<Record<string, unknown>> = [];
  const tx = {
    expedicao: {
      findFirst: jest.fn(async () => ({ numero: 'EXP-0230' })),
      findMany: jest.fn(async () => [{ numero: 'EXP-0230' }]),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { criadas.push(data); return { id: 999, ...data }; }),
    },
    pedidoItem: {
      update: jest.fn(async (a: Record<string, unknown>) => { itemUpd.push(a); return {}; }),
      findMany: jest.fn(async () => ITENS.map((i) => ({ quantidade: i.quantidade, quantidadeExpedida: i.id === 1452 ? 15 : 0 }))),
    },
    pedido: { update: jest.fn(async () => ({})) },
    $queryRaw: jest.fn(async () => [{ max: 229 }]),
  };
  const prisma = {
    ...tx,
    oP: { findUnique: jest.fn(async () => op) },
    pedido: {
      findUnique: jest.fn(async () => ({ id: 311, numero: 'PV227', empresaId: 1, etapa: 'parcial', clienteId: 5, itens: ITENS, cliente: { logradouro: 'Rua X', cidadeUf: 'São Paulo/SP', municipio: null, uf: null, cep: '01000-000' } })),
      update: tx.pedido.update,
    },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const svc = new ExpedicoesService(prisma as never, {} as never, {} as never);
  // Número e rastreio não são o que se testa aqui.
  (svc as unknown as { gerarNumero: () => Promise<string> }).gerarNumero = async () => 'EXP-0230';
  return { svc, criadas, itemUpd };
}

describe('expedição criada a partir das peças etiquetadas da OP', () => {
  it('OP-0257 (G1/G2): cai no item G1–G3 do PV227, não no PP–GG, e só com as 15 peças', async () => {
    const { svc, criadas, itemUpd } = montar();
    const e = await svc.criarDaOp(564, { g1: 10, G2: 5 }, 1);
    expect(e.numero).toBe('EXP-0230');
    expect(criadas[0]).toMatchObject({ pedidoId: 311, pecas: 15, parcial: true });
    expect((criadas[0].itens as Array<Record<string, unknown>>)[0]).toMatchObject({ pedidoItemId: 1452, quantidade: 15, grade: { G1: 10, G2: 5 } });
    expect(itemUpd[0]).toMatchObject({ where: { id: 1452 }, data: { quantidadeExpedida: { increment: 15 }, gradeExpedida: { G1: 10, G2: 5 } } });
  });

  it('sem saldo a expedir (já tem expedição com as peças): recusa e não cria nada', async () => {
    const { svc, criadas } = montar();
    await expect(svc.criarDaOp(564, { G1: 11 }, 1)).rejects.toThrow(/não tem saldo a expedir/);
    expect(criadas).toHaveLength(0);
  });

  it('OP avulsa (sem pedido) não vira expedição', async () => {
    const { svc } = montar({ numero: 'OP-0300', pedidoId: null, produtoId: 127, cor: null });
    await expect(svc.criarDaOp(600, { M: 2 }, 1)).rejects.toThrow(/não é de pedido/);
  });
});
