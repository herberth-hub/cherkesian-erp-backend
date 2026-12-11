import { ADICIONAL_HE, adicionalDaData, cargaSemanal, divisorMensal, jornadaDoDia } from './jornada.util';

const d = (s: string) => new Date(s + 'T00:00:00.000Z');
const EMPRESA = { jornadaDiaria: 9, jornadaSexta: 8, diasSemana: 5 };

describe('jornada da empresa (seg–qui 9 h, sexta 8 h)', () => {
  it('fecha 44 h na semana e 220 h no mês', () => {
    expect(cargaSemanal(EMPRESA)).toBe(44);
    expect(divisorMensal(EMPRESA)).toBe(220);
  });

  it('salário-hora bate com o da contabilidade (÷ 220)', () => {
    // relatório de médias do 13º/2026: 3.461,00 → 15,7318 · 1.995,84 → 9,0720
    expect(Number((3461 / divisorMensal(EMPRESA)).toFixed(4))).toBe(15.7318);
    expect(Number((1995.84 / divisorMensal(EMPRESA)).toFixed(4))).toBe(9.072);
  });

  it('jornada por dia: 9 h de segunda a quinta, 8 h na sexta, zero no fim de semana', () => {
    expect(jornadaDoDia(d('2026-12-07'), EMPRESA, false)).toBe(9); // segunda
    expect(jornadaDoDia(d('2026-12-10'), EMPRESA, false)).toBe(9); // quinta
    expect(jornadaDoDia(d('2026-12-11'), EMPRESA, false)).toBe(8); // sexta
    expect(jornadaDoDia(d('2026-12-12'), EMPRESA, false)).toBe(0); // sábado
    expect(jornadaDoDia(d('2026-12-13'), EMPRESA, false)).toBe(0); // domingo
  });

  it('feriado não tem jornada: o que trabalhar é extra a 100 %', () => {
    expect(jornadaDoDia(d('2026-12-25'), EMPRESA, true)).toBe(0);
    expect(adicionalDaData(d('2026-12-25'), true)).toBe(1);
  });

  it('adicional: 60 % em dia útil e sábado, 100 % no domingo', () => {
    expect(adicionalDaData(d('2026-12-10'), false)).toBe(ADICIONAL_HE);
    expect(adicionalDaData(d('2026-12-12'), false)).toBe(0.6);
    expect(adicionalDaData(d('2026-12-13'), false)).toBe(1);
  });
});

describe('cadastros fora do padrão', () => {
  it('sem sexta própria, a sexta vale como os outros dias (8 h × 5 = 40 h → 200)', () => {
    const f = { jornadaDiaria: 8, jornadaSexta: null, diasSemana: 5 };
    expect(jornadaDoDia(d('2026-12-11'), f, false)).toBe(8);
    expect(cargaSemanal(f)).toBe(40);
    expect(divisorMensal(f)).toBe(200);
  });

  it('seis dias por semana: sábado entra com a jornada normal', () => {
    const f = { jornadaDiaria: 7, jornadaSexta: null, diasSemana: 6 };
    expect(jornadaDoDia(d('2026-12-12'), f, false)).toBe(7);
    expect(cargaSemanal(f)).toBe(42);
  });

  it('cadastro vazio cai em 8 h de segunda a sexta', () => {
    expect(cargaSemanal({})).toBe(40);
  });
});
