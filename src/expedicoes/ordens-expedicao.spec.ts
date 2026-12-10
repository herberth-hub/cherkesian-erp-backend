/**
 * Painel da Expedição — as ordens enviadas ao setor.
 *
 * O setor deixou de ser avisado de boca: a expedição gerada no pedido aparece
 * como NOVA ORDEM na tela inicial do perfil `expedicao`. Estes testes seguram
 * as três promessas da tela: só aparece o que ainda não saiu, nada de dinheiro,
 * e o perfil enxerga apenas estoque e expedição.
 */
import { montarOrdens, situacaoDaOrdem } from './ordens-expedicao';
import { ExpedicoesService } from './expedicoes.service';
import { ACESSO_AREAS, perfilPodeAcessar } from '../common/rbac/acesso.config';

const AGORA = new Date('2026-12-10T15:00:00Z');
const exp = (over: Record<string, unknown>) => ({
  id: 1, numero: 'EXP-0001', pedidoId: 10, clienteId: 7, cidadeUf: 'Barueri/SP',
  pecas: 10, pecasConferidas: 0, volumes: 1, parcial: false, motivoAvulsa: null,
  nf: null, transportadora: null, conferenciaStatus: 'pendente',
  itens: [{ pedidoItemId: 1, produtoId: 5, descricao: 'POLO', cor: 'AZUL', quantidade: 10, valorUnit: 65.09, grade: { P: 4, M: 6 } }],
  data: new Date('2026-12-08T12:00:00Z'),
  ...over,
});
const NOMES = new Map([[7, 'CLIENTE TESTE']]);
const PEDIDOS = new Map([[10, {
  id: 10, numero: 'PV10', prazoEntrega: new Date('2026-12-20T00:00:00Z'), instrucoesEntrega: null,
  itens: [{ descricao: 'CALÇA', cor: 'PRETA', quantidade: 3, grade: null }],
}]]);

describe('situação da ordem de expedição', () => {
  it('pendente é NOVA; conferindo e conferida avançam; desconhecido não some da fila', () => {
    expect(situacaoDaOrdem('pendente')).toBe('nova');
    expect(situacaoDaOrdem('conferindo')).toBe('em_conferencia');
    expect(situacaoDaOrdem('conferida')).toBe('aguardando_despacho');
    expect(situacaoDaOrdem(null)).toBe('nova');
    expect(situacaoDaOrdem('qualquer-coisa')).toBe('nova');
  });
});

describe('ordens enviadas ao setor de expedição', () => {
  it('o que já foi despachado não aparece', () => {
    const r = montarOrdens([exp({}), exp({ id: 2, numero: 'EXP-0002', conferenciaStatus: 'despachado' })] as never, NOMES, PEDIDOS, AGORA);
    expect(r.map((o) => o.numero)).toEqual(['EXP-0001']);
  });

  it('não leva valor nenhum — só peça, cor, tamanho e quantidade', () => {
    const [o] = montarOrdens([exp({})] as never, NOMES, PEDIDOS, AGORA);
    expect(o.itens).toEqual([{ descricao: 'POLO', cor: 'AZUL', quantidade: 10, grade: { P: 4, M: 6 } }]);
    expect(JSON.stringify(o)).not.toMatch(/valorUnit|65\.09/);
  });

  it('traz pedido, cliente, prazo e há quantos dias a ordem está no setor', () => {
    const [o] = montarOrdens([exp({})] as never, NOMES, PEDIDOS, AGORA);
    expect(o).toMatchObject({ situacao: 'nova', pedidoNumero: 'PV10', clienteNome: 'CLIENTE TESTE', diasNoSetor: 2 });
    expect(o.prazoEntrega).toEqual(new Date('2026-12-20T00:00:00Z'));
  });

  it('expedição antiga, sem retrato dos itens, mostra os itens do pedido', () => {
    const [o] = montarOrdens([exp({ itens: null })] as never, NOMES, PEDIDOS, AGORA);
    expect(o.itens).toEqual([{ descricao: 'CALÇA', cor: 'PRETA', quantidade: 3, grade: null }]);
  });

  it('saída avulsa (sem pedido) entra com o motivo e sem número de pedido', () => {
    const [o] = montarOrdens([exp({ pedidoId: null, motivoAvulsa: 'Amostra' })] as never, NOMES, PEDIDOS, AGORA);
    expect(o).toMatchObject({ pedidoNumero: null, motivoAvulsa: 'Amostra', prazoEntrega: null });
  });

  it('fila: novas primeiro, depois em conferência, depois as que só faltam sair — a mais antiga na frente', () => {
    const r = montarOrdens([
      exp({ id: 1, numero: 'A', conferenciaStatus: 'conferida', data: new Date('2026-11-01T12:00:00Z') }),
      exp({ id: 2, numero: 'B', conferenciaStatus: 'pendente', data: new Date('2026-12-09T12:00:00Z') }),
      exp({ id: 3, numero: 'C', conferenciaStatus: 'conferindo', data: new Date('2026-12-01T12:00:00Z') }),
      exp({ id: 4, numero: 'D', conferenciaStatus: 'pendente', data: new Date('2026-12-05T12:00:00Z') }),
    ] as never, NOMES, PEDIDOS, AGORA);
    expect(r.map((o) => o.numero)).toEqual(['D', 'B', 'C', 'A']);
  });

  it('o serviço pede ao banco só o que está aberto, dos clientes da empresa', async () => {
    const pedido: { where?: unknown } = {};
    const prisma = {
      cliente: { findMany: () => Promise.resolve([{ id: 7, nome: 'CLIENTE TESTE' }]) },
      expedicao: { findMany: (args: { where: unknown }) => { pedido.where = args.where; return Promise.resolve([exp({})]); } },
      pedido: { findMany: () => Promise.resolve([...PEDIDOS.values()]) },
    };
    const svc = new ExpedicoesService(prisma as never, {} as never, {} as never);
    const r = await svc.ordens(1);
    expect(pedido.where).toEqual({ clienteId: { in: [7] }, conferenciaStatus: { not: 'despachado' } });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ numero: 'EXP-0001', pedidoNumero: 'PV10', clienteNome: 'CLIENTE TESTE' });
  });
});

describe('perfil expedição', () => {
  it('enxerga apenas estoque e expedição', () => {
    expect([...(ACESSO_AREAS.expedicao as readonly string[])].sort()).toEqual(['estoque', 'expedicao']);
  });

  it('não entra no painel geral, na TV, em vendas, clientes nem no financeiro', () => {
    for (const area of ['dashboard', 'tv', 'vendas', 'clientes', 'receber', 'pagar', 'diretoria', 'anomalias'] as const) {
      expect(perfilPodeAcessar('expedicao', area)).toBe(false);
    }
  });
});
