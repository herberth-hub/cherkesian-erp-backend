import { CreditoService } from './credito.service';

/**
 * 16/12/2026: cliente com CPF (sem Serasa configurada) era barrado por um score
 * SIMULADO tirado dos 3 últimos dígitos do CPF — restrição inventada.
 */
function montar(consultaGuardada: Record<string, unknown> | null) {
  const criadas: Array<Record<string, unknown>> = [];
  const prisma = {
    creditoConfig: { findUnique: async () => ({ empresaId: 1, ativo: true, provedor: 'auto', apiUrl: null, apiToken: null, scoreMin: 500, bloqueiaPedido: true, validadeDias: 30, authType: 'bearer' }) },
    cliente: { findUnique: async () => ({ id: 168, empresaId: 1, cnpjCpf: '000.000.001-01', creditoLiberado: false }) },
    consultaCredito: {
      findFirst: async () => consultaGuardada,
      create: async ({ data }: { data: Record<string, unknown> }) => { criadas.push(data); return { id: 9, ...data }; },
    },
  };
  const config = { get: () => undefined };
  return { svc: new CreditoService(prisma as never, config as never), criadas };
}

describe('crédito: CPF sem serviço de consulta', () => {
  it('não inventa restrição: o pedido passa e a consulta diz por quê', async () => {
    const { svc, criadas } = montar(null);
    const r = await svc.avaliarParaPedido(168, 1, 'teste', { formaPagamento: 'a prazo 30 dias' });
    expect(r.permitido).toBe(true);
    expect(criadas[0]).toMatchObject({ fonte: 'sem_consulta', situacao: 'regular' });
  });

  it('restrição SIMULADA guardada antes não vale mais: consulta de novo', async () => {
    const { svc, criadas } = montar({ id: 1, fonte: 'simulado', situacao: 'restricao', score: 301, resumo: 'Score simulado 301 (com restrição)' });
    const r = await svc.avaliarParaPedido(168, 1, 'teste', { formaPagamento: 'à vista' });
    expect(r.permitido).toBe(true);
    expect(criadas).toHaveLength(1);
  });

  it('restrição de verdade continua barrando a prazo', async () => {
    const { svc } = montar({ id: 1, fonte: 'externo', situacao: 'restricao', score: 200, resumo: 'Serasa: restrição' });
    const r = await svc.avaliarParaPedido(168, 1, 'teste', { formaPagamento: '30/45/60 dias' });
    expect(r.permitido).toBe(false);
    const avista = await svc.avaliarParaPedido(168, 1, 'teste', { formaPagamento: 'à vista', aVistaConfirmado: true });
    expect(avista.permitido).toBe(true);
  });
});
