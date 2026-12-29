import { Prisma } from '@prisma/client';
import { ContasReceberService } from './contas-receber.service';

/**
 * Regra do Herberth (29/12/2026): TODO título quitado gera 2,5% para ele —
 * qualquer cliente, com ou sem representante, com ou sem pedido — sobre o
 * LÍQUIDO da empresa emissora, mesmo quando o título nasceu sem `filialId`.
 */
describe('comissão automática em todo título', () => {
  const D = (n: number) => new Prisma.Decimal(n);

  function montar(titulo: Record<string, unknown>, extras: { nfFilial?: number | null; pedido?: Record<string, unknown> | null; cliente?: Record<string, unknown> } = {}) {
    const criadas: Array<Record<string, unknown>> = [];
    const prisma = {
      contaReceber: {
        findUnique: jest.fn(async () => titulo),
        update: jest.fn(async () => ({})),
      },
      notaFiscal: { findUnique: jest.fn(async () => ({ filialId: extras.nfFilial ?? null })) },
      pedido: { findUnique: jest.fn(async () => extras.pedido ?? null) },
      filial: { findUnique: jest.fn(async ({ where }: { where: { id: number } }) => ({ impostoVendaPercent: where.id === 3 ? D(11) : null })) },
      cliente: { findUnique: jest.fn(async () => ({ nome: 'CLIENTE QUALQUER', representante: null, comissaoPercent: null, comissaoComImposto: null, ...(extras.cliente ?? {}) })) },
      $transaction: jest.fn(async (fn: (tx: unknown) => Promise<void>) =>
        fn({
          comissao: { create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { criadas.push(data); return data; }) },
          contaReceber: { update: jest.fn(async () => ({})) },
        })),
    };
    const svc = new ContasReceberService(prisma as never);
    return { svc, criadas };
  }

  const gerar = (svc: ContasReceberService, id: number) =>
    (svc as unknown as { gerarComissoesVenda: (id: number, e: number) => Promise<void> }).gerarComissoesVenda(id, 1);

  it('título SEM pedido gera os 2,5% do Herberth, pendurado no título', async () => {
    const { svc, criadas } = montar({ id: 9, clienteId: 5, pedidoId: null, notaFiscalId: 40, filialId: null, valor: D(1000), pago: D(1000), comissaoGerada: false }, { nfFilial: 3 });
    await gerar(svc, 9);
    expect(criadas).toHaveLength(1);
    expect(criadas[0]).toMatchObject({ vendedor: 'HERBERTH', pedidoId: null, contaReceberId: 9, baseImposto: 'liquido' });
    // Empresa da NF = HC Quality (11%): líquido 890 → 2,5% = 22,25.
    expect(Number(criadas[0].comissao)).toBeCloseTo(22.25, 2);
  });

  it('título sem empresa usa a do pedido para descontar o imposto', async () => {
    const { svc, criadas } = montar(
      { id: 10, clienteId: 5, pedidoId: 77, notaFiscalId: null, filialId: null, valor: D(1000), pago: D(1000), comissaoGerada: false },
      { pedido: { filialId: 3, comissaoRepresentante: 'FULANO', comissaoPercent: D(5), comissaoComImposto: false } },
    );
    await gerar(svc, 10);
    const herb = criadas.find((c) => c.vendedor === 'HERBERTH');
    const rep = criadas.find((c) => c.vendedor === 'FULANO');
    expect(Number(herb?.comissao)).toBeCloseTo(22.25, 2);
    // O representante ganha À PARTE — não substitui os 2,5% do Herberth.
    expect(Number(rep?.comissao)).toBeCloseTo(44.5, 2);
  });

  it('não gera de novo um título já comissionado', async () => {
    const { svc, criadas } = montar({ id: 11, clienteId: 5, pedidoId: null, notaFiscalId: null, filialId: null, valor: D(1000), pago: D(1000), comissaoGerada: true });
    await gerar(svc, 11);
    expect(criadas).toHaveLength(0);
  });
});
