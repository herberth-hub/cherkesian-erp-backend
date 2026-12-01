import { decidirCora } from './boleto-cora.service';
import { CoraCobranca } from './extrato/fontes/cora.fonte';

const base: CoraCobranca = { id: 'inv_x', status: 'OPEN', total_amount: 148320, total_paid: 0, payments: [] };
const agora = new Date('2026-12-20T15:00:00Z');

describe('decidirCora — baixa automática do boleto Cora', () => {
  it('em aberto ou atrasado: só aguarda', () => {
    expect(decidirCora(base, 1483.2, agora)).toEqual({ acao: 'aguardar' });
    expect(decidirCora({ ...base, status: 'LATE' }, 1483.2, agora)).toEqual({ acao: 'aguardar' });
    expect(decidirCora({ ...base, status: 'IN_PAYMENT' }, 1483.2, agora)).toEqual({ acao: 'aguardar' });
  });

  it('pago no valor: baixa o saldo na data do pagamento do banco', () => {
    const d = decidirCora({ ...base, status: 'PAID', total_paid: 148320, payments: [{ total_paid: 148320, finalized_at: '2026-12-15T13:10:00Z' }] }, 1483.2, agora);
    expect(d).toEqual({ acao: 'baixar', recebido: 1483.2, baixa: 1483.2, juros: 0, em: new Date('2026-12-15T13:10:00Z') });
  });

  it('pago com atraso: o excedente vira juros, não principal', () => {
    const d = decidirCora({ ...base, status: 'PAID', total_paid: 151286, occurrence_date: '2026-12-22' }, 1483.2, agora);
    expect(d).toMatchObject({ acao: 'baixar', baixa: 1483.2, juros: 29.66 });
  });

  it('sem total_paid usa a soma dos pagamentos, e sem data usa agora', () => {
    const d = decidirCora({ ...base, status: 'PAID', total_paid: null, payments: [{ total_paid: 50000 }] }, 1483.2, agora);
    expect(d).toEqual({ acao: 'baixar', recebido: 500, baixa: 500, juros: 0, em: agora });
  });

  it('título já quitado à mão: não baixa de novo', () => {
    expect(decidirCora({ ...base, status: 'PAID', total_paid: 148320 }, 0, agora)).toMatchObject({ acao: 'ja_quitado' });
  });

  it('cancelado no Cora', () => {
    expect(decidirCora({ ...base, status: 'CANCELLED' }, 1483.2, agora)).toEqual({ acao: 'cancelado' });
  });
});
