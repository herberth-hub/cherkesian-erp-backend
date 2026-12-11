/**
 * Jornada e hora extra — regra informada pelo diretor em 10/12/2026 e a que a
 * contabilidade usa na folha:
 *
 *  - expediente de segunda a quinta das 7h30 às 17h30 e sexta das 7h30 às 16h30,
 *    sempre com 1 h de almoço: 9 h + 9 h + 9 h + 9 h + 8 h = 44 h semanais (o sábado
 *    é compensado durante a semana);
 *  - salário-hora = salário ÷ 220 (44 h × 5, CLT art. 64);
 *  - hora extra de dia útil e de sábado com 60 % (convenção do vestuário de Barueri);
 *  - hora trabalhada em domingo ou feriado com 100 %.
 *
 * A jornada mora no cadastro do colaborador: `jornadaDiaria` (segunda a quinta),
 * `jornadaSexta` (vazio = igual aos outros dias) e `diasSemana`.
 */
export const ADICIONAL_HE = 0.6;
export const ADICIONAL_HE_DOMINGO_FERIADO = 1.0;

export interface JornadaCadastro {
  jornadaDiaria?: unknown; // horas de segunda a quinta
  jornadaSexta?: unknown; // horas na sexta; null = igual a jornadaDiaria
  diasSemana?: number | null; // 5 = seg–sex, 6 = seg–sáb, 7 = todos os dias
}

const num = (v: unknown, padrao: number): number => {
  const n = v == null || v === '' ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : padrao;
};

/** Horas contratadas para um dia da semana (0 = domingo … 6 = sábado), sem olhar feriado. */
export function jornadaDoDiaDaSemana(dow: number, f: JornadaCadastro): number {
  const dias = f.diasSemana ?? 5;
  const normal = num(f.jornadaDiaria, 8);
  if (dow === 0) return dias >= 7 ? normal : 0;
  if (dow === 6) return dias >= 6 ? normal : 0;
  if (dow > dias) return 0; // quem trabalha menos de 5 dias: os primeiros da semana
  if (dow === 5) return num(f.jornadaSexta, normal);
  return normal;
}

/** Horas contratadas para a data: em feriado é zero (tudo o que trabalhar é extra). */
export function jornadaDoDia(data: Date, f: JornadaCadastro, feriado: boolean): number {
  return feriado ? 0 : jornadaDoDiaDaSemana(data.getUTCDay(), f);
}

/** Horas da semana cheia do colaborador (44 no expediente da empresa). */
export function cargaSemanal(f: JornadaCadastro): number {
  let t = 0;
  for (let dow = 0; dow <= 6; dow++) t += jornadaDoDiaDaSemana(dow, f);
  return Number(t.toFixed(2));
}

/** Divisor do salário-hora: horas da semana × 5 (44 h → 220; 40 h → 200). */
export function divisorMensal(f: JornadaCadastro): number {
  return Number((cargaSemanal(f) * 5).toFixed(2));
}

/** Adicional da hora extra feita na data: 100 % em domingo e feriado, 60 % no resto. */
export function adicionalDaData(data: Date, feriado: boolean): number {
  return feriado || data.getUTCDay() === 0 ? ADICIONAL_HE_DOMINGO_FERIADO : ADICIONAL_HE;
}
