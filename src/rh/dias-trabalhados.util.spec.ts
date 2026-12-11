import { diasTrabalhadosNoMes, feriadosNacionais, pascoa } from './dias-trabalhados.util';

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe('dias trabalhados no mês (base do VT e do VR por dia)', () => {
  it('acha a Páscoa e a Sexta-feira Santa', () => {
    expect(pascoa(2026).toISOString().slice(0, 10)).toBe('2026-04-05');
    expect(pascoa(2027).toISOString().slice(0, 10)).toBe('2027-03-28');
    expect(feriadosNacionais(2026).get('2026-04-03')).toBe('Sexta-feira Santa');
  });

  it('dezembro/2026 cheio: 22 dias úteis (Natal cai numa sexta)', () => {
    expect(diasTrabalhadosNoMes({ ano: 2026, mes0: 11 }).dias).toBe(22);
  });

  it('férias coletivas de 19/12/2026 a 04/01/2027: 14 dias em dezembro e 19 em janeiro', () => {
    const coletivas = [{ inicio: d('2026-12-19'), fim: d('2027-01-04') }];
    const dez = diasTrabalhadosNoMes({ ano: 2026, mes0: 11, parados: coletivas });
    expect(dez.dias).toBe(14);
    expect(dez.datas[dez.datas.length - 1]).toBe('2026-12-18');
    const jan = diasTrabalhadosNoMes({ ano: 2027, mes0: 0, parados: coletivas });
    expect(jan.dias).toBe(19);
    expect(jan.datas[0]).toBe('2027-01-05');
  });

  it('desconta feriado nacional em dia de semana', () => {
    // Novembro/2026: 21 dias de seg a sex; Finados (02, segunda) e Consciência Negra (20, sexta) caem em dia útil.
    expect(diasTrabalhadosNoMes({ ano: 2026, mes0: 10 }).dias).toBe(19);
  });

  it('respeita admissão e demissão no meio do mês', () => {
    expect(diasTrabalhadosNoMes({ ano: 2026, mes0: 9, admissao: d('2026-10-15') }).datas[0]).toBe('2026-10-15');
    expect(diasTrabalhadosNoMes({ ano: 2026, mes0: 9, admissao: d('2026-10-15') }).dias).toBe(12);
    expect(diasTrabalhadosNoMes({ ano: 2026, mes0: 9, demissao: d('2026-10-09') }).dias).toBe(7);
  });

  it('soma recesso da empresa com afastamento do colaborador sem contar o mesmo dia duas vezes', () => {
    const r = diasTrabalhadosNoMes({
      ano: 2026, mes0: 11,
      parados: [{ inicio: d('2026-12-19'), fim: d('2027-01-04') }, { inicio: d('2026-12-17'), fim: d('2026-12-21') }],
    });
    expect(r.dias).toBe(12);
  });

  it('quem trabalha 6 dias conta o sábado', () => {
    expect(diasTrabalhadosNoMes({ ano: 2026, mes0: 11, diasSemana: 6 }).dias).toBe(26);
  });
});
