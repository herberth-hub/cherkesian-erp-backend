/**
 * Pop-up "Novas tarefas" × carteira do vendedor.
 *
 * O caso real de dez/2026: logada como `sabrina` (perfil `vendedor`), o pop-up
 * trazia 9 pedidos aprovados — INTS, Consigaz etc. —, nenhum deles da carteira
 * dela. O filtro por ÁREA deixa passar, porque `pedido_novo` vai para `vendas`
 * e todo vendedor enxerga `vendas`. Quem corta é a carteira.
 */
import { NotificacoesService } from './notificacoes.service';
import { AuthUser } from '../auth/auth.types';

const SABRINA = { sub: 15, nome: 'Sabrina Campos', usuario: 'sabrina', acesso: 'vendedor', empresaId: 1 } as AuthUser;
const ADMIN = { sub: 1, nome: 'Herberth Cherkesian', usuario: 'admin', acesso: 'total', empresaId: 1 } as AuthUser;
const PCP = { sub: 7, nome: 'PCP', usuario: 'pcp', acesso: 'producao', empresaId: 1 } as AuthUser;

/** Carteira da Sabrina: clientes 10 e 11. Os pedidos 500/501 são dela; 900 não. */
const PEDIDOS = [
  { id: 500, clienteId: 10, comissaoRepresentante: 'SABRINA CAMPOS', vendedorId: null },
  { id: 501, clienteId: 11, comissaoRepresentante: null, vendedorId: null },
  { id: 900, clienteId: 77, comissaoRepresentante: 'RITA', vendedorId: null },
];
const CLIENTES = [
  { id: 10, representante: 'SABRINA CAMPOS' },
  { id: 11, representante: 'sabrina campos' },
  { id: 77, representante: 'RITA' },
];
const ANOMALIAS = [
  { id: 1, clienteId: 10, pedidoId: null }, // dela, pelo cliente
  { id: 2, clienteId: null, pedidoId: 900 }, // de outra carteira, só pelo pedido
];

const notif = (id: number, extra: Partial<Record<string, unknown>> = {}) => ({
  id,
  tipo: 'pedido_novo',
  areas: ['vendas', 'pcp', 'producao'],
  titulo: `Pedido aprovado PV${id}`,
  mensagem: '…',
  refTipo: 'pedido',
  refId: null as number | null,
  criadoEm: new Date(),
  ciencias: [] as Array<{ id: number }>,
  ...extra,
});

const servicoCom = (notificacoes: ReturnType<typeof notif>[]) => {
  const prisma = {
    notificacao: { findMany: () => Promise.resolve(notificacoes) },
    cliente: { findMany: () => Promise.resolve(CLIENTES) },
    contrato: { findMany: () => Promise.resolve([]) },
    pedido: {
      findMany: ({ where }: { where?: { id?: { in: number[] } } } = {}) =>
        Promise.resolve(where?.id ? PEDIDOS.filter((p) => where.id!.in.includes(p.id)) : PEDIDOS),
    },
    anomalia: {
      findMany: ({ where }: { where: { id: { in: number[] } } }) =>
        Promise.resolve(ANOMALIAS.filter((a) => where.id.in.includes(a.id))),
    },
  };
  return new NotificacoesService(prisma as never);
};

describe('notificações × carteira do vendedor', () => {
  it('vendedora só recebe a tarefa do pedido que é dela', async () => {
    const svc = servicoCom([
      notif(1, { refId: 500 }), // cliente 10 — dela
      notif(2, { refId: 900 }), // cliente 77 — da Rita
      notif(3, { refId: 501 }), // cliente 11 — dela
    ]);
    const pend = await svc.pendentes(SABRINA);
    expect(pend.map((p) => p.refId).sort()).toEqual([500, 501]);
  });

  it('anomalia entra pela carteira, pelo cliente ou pelo pedido', async () => {
    const svc = servicoCom([
      notif(1, { tipo: 'anomalia', areas: ['anomalias'], refTipo: 'anomalia', refId: 1 }),
      notif(2, { tipo: 'anomalia', areas: ['anomalias'], refTipo: 'anomalia', refId: 2 }),
    ]);
    const pend = await svc.pendentes(SABRINA);
    expect(pend.map((p) => p.refId)).toEqual([1]);
  });

  it('tarefa sem referência a cliente não vai para o vendedor', async () => {
    const svc = servicoCom([notif(1, { tipo: 'aviso', refTipo: null, refId: null })]);
    await expect(svc.pendentes(SABRINA)).resolves.toEqual([]);
  });

  it('admin continua vendo todas — a carteira não limita quem não é vendedor', async () => {
    const svc = servicoCom([notif(1, { refId: 500 }), notif(2, { refId: 900 }), notif(3, { refId: 501 })]);
    const pend = await svc.pendentes(ADMIN);
    expect(pend.map((p) => p.refId).sort()).toEqual([500, 501, 900]);
  });

  it('produção continua vendo o que é da área dela, sem carteira', async () => {
    const svc = servicoCom([notif(1, { refId: 900 })]);
    const pend = await svc.pendentes(PCP);
    expect(pend.map((p) => p.refId)).toEqual([900]);
  });

  it('o que o usuário já deu ciência não volta', async () => {
    const svc = servicoCom([notif(1, { refId: 500, ciencias: [{ id: 1 }] }), notif(2, { refId: 501 })]);
    const pend = await svc.pendentes(SABRINA);
    expect(pend.map((p) => p.refId)).toEqual([501]);
  });
});
