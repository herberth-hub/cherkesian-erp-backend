/**
 * RADARES DE PRAZO DO DASHBOARD × CARTEIRA.
 *
 * Os contadores do topo do dashboard do vendedor já vinham filtrados pela
 * carteira. As duas LISTAS de prazo — "entregas nos próximos 15 dias" (por OP)
 * e "pedidos com prazo" — não: saíam com a empresa inteira, com número de OP,
 * número de pedido e nome do cliente dos outros vendedores.
 *
 * O prisma aqui responde vazio a tudo e só anota o `where` de cada consulta:
 * o que se prova é que as duas consultas de radar carregam o recorte.
 */
import { DashboardService } from './dashboard.service';
import { AuthUser } from '../auth/auth.types';

const SABRINA = { sub: 15, nome: 'Sabrina Campos', usuario: 'sabrina', acesso: 'vendedor', empresaId: 1 } as AuthUser;
const COMERCIAL = { sub: 7, nome: 'Marcello', usuario: 'marcello', acesso: 'comercial', empresaId: 1 } as AuthUser;

type Chamada = { modelo: string; metodo: string; where: Record<string, unknown> };

function servico() {
  const chamadas: Chamada[] = [];
  const prisma = new Proxy({}, {
    get: (_t, modelo: string) => new Proxy({}, {
      get: (_m, metodo: string) => (args: { where?: Record<string, unknown>; select?: Record<string, unknown> } = {}) => {
        chamadas.push({ modelo, metodo, where: args.where ?? {} });
        if (metodo === 'count') return Promise.resolve(0);
        // a carteira é montada por `Cliente.representante`
        if (modelo === 'cliente' && args.select?.representante) {
          return Promise.resolve([{ id: 10, representante: 'SABRINA CAMPOS' }, { id: 20, representante: 'RITA' }]);
        }
        return Promise.resolve([]);
      },
    }),
  });
  const financeiro = { fluxo: () => Promise.resolve({ aberto: { aReceber: 0, aPagar: 0 }, realizado: { saldo: 0 }, saldoProjetado: 0 }) };
  return { svc: new DashboardService(prisma as never, financeiro as never), chamadas };
}

/** As duas consultas de radar: OPs com `entregaPrev` e pedidos com `prazoEntrega`. */
const radarOps = (c: Chamada[]) => c.filter((x) => x.modelo === 'oP' && 'entregaPrev' in x.where);
const radarPedidos = (c: Chamada[]) => c.filter((x) => x.modelo === 'pedido' && 'prazoEntrega' in x.where);

describe('radares de prazo do dashboard', () => {
  it('vendedor: o radar de OPs e o de pedidos saem só com a carteira dele', async () => {
    const { svc, chamadas } = servico();
    const r = (await svc.kpis(1, 'vendedor', SABRINA)) as Record<string, unknown>;

    expect(radarOps(chamadas)).toHaveLength(1);
    expect(radarOps(chamadas)[0].where.pedido).toMatchObject({ empresaId: 1, clienteId: { in: [10] } });
    expect(radarPedidos(chamadas)).toHaveLength(1);
    expect(radarPedidos(chamadas)[0].where).toMatchObject({ empresaId: 1, clienteId: { in: [10] } });
    // e o painel continua dizendo que é a visão de carteira
    expect(r.escopo).toMatchObject({ carteira: true, clientes: 1 });
  });

  it('comercial: os radares continuam com a empresa inteira', async () => {
    const { svc, chamadas } = servico();
    await svc.kpis(1, 'comercial', COMERCIAL);
    expect(radarOps(chamadas)[0].where.pedido).toEqual({ empresaId: 1 });
    expect(radarPedidos(chamadas)[0].where).not.toHaveProperty('clienteId');
  });
});
