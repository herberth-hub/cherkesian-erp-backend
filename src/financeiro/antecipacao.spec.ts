/**
 * Duplicata descontada não é dinheiro a receber (regra do Herberth, 28/12/2026):
 * o fluxo de caixa deixa de fora e mostra à parte.
 */
import { Prisma } from '@prisma/client';
import { FinanceiroService } from './financeiro.service';
import { resumoAntecipados } from './antecipacao.util';

const D = (n: number) => new Prisma.Decimal(n);
const daqui = (d: number) => { const x = new Date(); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() + d); return x; };

describe('duplicata descontada fora do a receber', () => {
  const receber = [
    { id: 1, empresaId: 1, clienteId: 9, valor: D(12870), pago: D(0), vencimento: daqui(14), antecipadoEm: new Date() }, // 2892 Socred
    { id: 2, empresaId: 1, clienteId: 9, valor: D(19500), pago: D(0), vencimento: daqui(3), antecipadoEm: null },
  ];
  const prisma = {
    contaReceber: {
      findMany: () => Promise.resolve(receber),
      aggregate: () => Promise.resolve({ _sum: { pago: D(0) } }),
    },
    contaPagar: { findMany: () => Promise.resolve([]), aggregate: () => Promise.resolve({ _sum: { pago: D(0) } }) },
    cliente: { findMany: () => Promise.resolve([{ id: 9, nome: 'TELLERINA' }]) },
    fornecedor: { findMany: () => Promise.resolve([]) },
  };
  const svc = new FinanceiroService(prisma as never);

  it('resumo soma só as antecipadas em aberto', () => {
    expect(resumoAntecipados(receber)).toMatchObject({ qtd: 1, total: 12870 });
  });

  it('fluxo: a receber e projeção sem a descontada; ela aparece em "antecipado"', async () => {
    const f = await svc.fluxo(1);
    expect(f.aberto.aReceber).toBe('19500.00');
    expect(f.antecipado).toMatchObject({ qtd: 1, total: 12870 });
  });
});
