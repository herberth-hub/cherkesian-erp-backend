import { periodoAPartirDe, periodosCalculados, situacaoDoPeriodo } from './ferias-controle.util';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const iso = (x: Date) => x.toISOString().slice(0, 10);

describe('controle de férias (aquisitivo, concessivo e aviso de 2 meses)', () => {
  it('monta o aquisitivo de 12 meses e o concessivo dos 12 seguintes', () => {
    const p = periodoAPartirDe(d('2025-03-24'));
    expect([iso(p.aquisitivoInicio), iso(p.aquisitivoFim), iso(p.limite)]).toEqual(['2025-03-24', '2026-03-23', '2027-03-23']);
  });

  it('gera um período por ano de contrato, até o que está em curso', () => {
    const ps = periodosCalculados(d('2023-12-07'), d('2026-12-10'));
    expect(ps.map((p) => iso(p.aquisitivoInicio))).toEqual(['2023-12-07', '2024-12-07', '2025-12-07', '2026-12-07']);
    expect(iso(ps[1].limite)).toBe('2026-12-06');
  });

  it('não gera período depois da demissão', () => {
    expect(periodosCalculados(d('2024-01-10'), d('2026-12-10'), d('2025-06-30')).length).toBe(2);
  });

  it('período ainda em aquisição não gera aviso', () => {
    const s = situacaoDoPeriodo(periodoAPartirDe(d('2026-04-14')), 30, 0, d('2026-12-10'));
    expect(s.situacao).toBe('em_aquisicao');
  });

  it('avisa 60 dias antes do último dia para COMEÇAR os 30 dias', () => {
    const p = periodoAPartirDe(d('2025-03-24')); // limite 23/03/2027 → começar até 22/02/2027
    expect(iso(situacaoDoPeriodo(p, 30, 0, d('2026-12-10')).comecarAte)).toBe('2027-02-22');
    expect(situacaoDoPeriodo(p, 30, 0, d('2026-12-23')).situacao).toBe('em_dia');   // 61 dias
    expect(situacaoDoPeriodo(p, 30, 0, d('2026-12-24')).situacao).toBe('a_vencer'); // 60 dias
  });

  it('com parte já gozada o prazo para começar o saldo fica mais longe', () => {
    const p = periodoAPartirDe(d('2025-03-24'));
    const s = situacaoDoPeriodo(p, 30, 20, d('2026-12-10'));
    expect(s.saldo).toBe(10);
    expect(iso(s.comecarAte)).toBe('2027-03-14');
  });

  it('marca que já não cabe, e depois vencida', () => {
    const p = periodoAPartirDe(d('2024-12-07')); // limite 06/12/2026
    const antes = situacaoDoPeriodo(p, 30, 0, d('2026-11-20'));
    expect(antes.situacao).toBe('a_vencer');
    expect(antes.naoCabeMais).toBe(true);
    expect(situacaoDoPeriodo(p, 30, 0, d('2026-12-10')).situacao).toBe('vencida');
  });

  it('tudo gozado = quitada, mesmo depois do limite', () => {
    expect(situacaoDoPeriodo(periodoAPartirDe(d('2023-12-07')), 30, 30, d('2026-12-10')).situacao).toBe('quitada');
  });
});
