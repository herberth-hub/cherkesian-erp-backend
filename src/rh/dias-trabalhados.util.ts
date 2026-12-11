/**
 * Dias de expediente de um colaborador num mês — a base do VT e do VR pagos por dia.
 *
 * Conta os dias da semana em que ele trabalha (5 = seg–sex, 6 = seg–sáb), tira os
 * feriados nacionais e os períodos parados: férias coletivas / recesso da empresa e
 * férias, licença ou atestado do próprio colaborador. Também respeita admissão e
 * demissão no meio do mês. Tudo em datas UTC (é como o banco guarda o dia).
 */
export interface Periodo { inicio: Date; fim: Date }

const dia = (d: Date): string => d.toISOString().slice(0, 10);

/** Domingo de Páscoa (algoritmo de Meeus/Butcher), em UTC. */
export function pascoa(ano: number): Date {
  const a = ano % 19, b = Math.floor(ano / 100), c = ano % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31), diaMes = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(ano, mes - 1, diaMes));
}

/**
 * Feriados NACIONAIS (Lei 662/49, 6.802/80, 10.607/02 e 14.759/23) + Sexta-feira
 * Santa. Carnaval, Corpus Christi e feriado municipal/estadual não entram: quando a
 * empresa para nesses dias, cadastra como dia sem expediente.
 */
export function feriadosNacionais(ano: number): Map<string, string> {
  const m = new Map<string, string>();
  const fixo = (mes: number, d: number, nome: string) => m.set(dia(new Date(Date.UTC(ano, mes - 1, d))), nome);
  fixo(1, 1, 'Confraternização Universal');
  fixo(4, 21, 'Tiradentes');
  fixo(5, 1, 'Dia do Trabalho');
  fixo(9, 7, 'Independência');
  fixo(10, 12, 'Nossa Senhora Aparecida');
  fixo(11, 2, 'Finados');
  fixo(11, 15, 'Proclamação da República');
  fixo(11, 20, 'Consciência Negra');
  fixo(12, 25, 'Natal');
  m.set(dia(new Date(pascoa(ano).getTime() - 2 * 86400000)), 'Sexta-feira Santa');
  return m;
}

/** O colaborador trabalha neste dia da semana? (0 = domingo … 6 = sábado) */
function diaDeTrabalho(dow: number, diasSemana: number): boolean {
  if (diasSemana >= 7) return true;
  if (diasSemana === 6) return dow >= 1 && dow <= 6;
  return dow >= 1 && dow <= 5;
}

export function diasTrabalhadosNoMes(p: {
  ano: number;
  /** 0 = janeiro */
  mes0: number;
  diasSemana?: number | null;
  admissao?: Date | null;
  demissao?: Date | null;
  /** Recesso da empresa e afastamentos do colaborador. */
  parados?: Periodo[];
}): { dias: number; datas: string[] } {
  const feriados = feriadosNacionais(p.ano);
  const adm = p.admissao ? dia(p.admissao) : null;
  const dem = p.demissao ? dia(p.demissao) : null;
  const parados = (p.parados ?? []).map((x) => [dia(x.inicio), dia(x.fim)] as const);
  const datas: string[] = [];
  const ultimo = new Date(Date.UTC(p.ano, p.mes0 + 1, 0)).getUTCDate();
  for (let d = 1; d <= ultimo; d++) {
    const data = new Date(Date.UTC(p.ano, p.mes0, d));
    const k = dia(data);
    if (!diaDeTrabalho(data.getUTCDay(), p.diasSemana ?? 5)) continue;
    if (feriados.has(k)) continue;
    if (adm && k < adm) continue;
    if (dem && k > dem) continue;
    if (parados.some(([a, b]) => k >= a && k <= b)) continue;
    datas.push(k);
  }
  return { dias: datas.length, datas };
}
