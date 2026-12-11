/**
 * Controle de férias: período aquisitivo, prazo de concessão e o aviso de vencimento.
 *
 * CLT art. 130/134: a cada 12 meses de contrato (período AQUISITIVO) o empregado
 * adquire o direito a férias, que têm de ser concedidas nos 12 meses seguintes
 * (período CONCESSIVO). Art. 137 e Súmula 81 do TST: o que for gozado depois do
 * fim do concessivo é pago em DOBRO. Por isso o que importa não é só a data final,
 * mas o último dia em que ainda dá para COMEÇAR os dias que faltam.
 *
 * O relatório da contabilidade é a fonte da verdade (faltas mudam dias de direito,
 * afastamentos deslocam o período). Na falta dele, o período é CALCULADO pela data
 * de admissão e fica marcado como tal — sem presumir que as férias foram gozadas.
 */
export const DIAS_AVISO_FERIAS = 60; // 2 meses de antecedência (pedido do diretor)
const DIA = 86400000;

export interface PeriodoBase {
  aquisitivoInicio: Date;
  aquisitivoFim: Date;
  /** Fim do período concessivo: as férias têm de TERMINAR até aqui. */
  limite: Date;
}

export type SituacaoFerias = 'em_aquisicao' | 'em_dia' | 'a_vencer' | 'vencida' | 'quitada';

const utc = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const maisAnos = (d: Date, n: number) => new Date(Date.UTC(d.getUTCFullYear() + n, d.getUTCMonth(), d.getUTCDate()));
const maisDias = (d: Date, n: number) => new Date(d.getTime() + n * DIA);

/** Período aquisitivo que começa em `inicio` e o concessivo que o segue. */
export function periodoAPartirDe(inicio: Date): PeriodoBase {
  const ini = utc(inicio);
  const aquisitivoFim = maisDias(maisAnos(ini, 1), -1);
  return { aquisitivoInicio: ini, aquisitivoFim, limite: maisDias(maisAnos(ini, 2), -1) };
}

/**
 * Períodos calculados a partir de `desde` (a admissão, ou o dia seguinte ao último
 * período informado pela contabilidade) até o que está em curso hoje.
 */
export function periodosCalculados(desde: Date, hoje: Date, demissao?: Date | null): PeriodoBase[] {
  const fimContrato = demissao ? utc(demissao) : null;
  const out: PeriodoBase[] = [];
  let ini = utc(desde);
  for (let i = 0; i < 60 && ini <= utc(hoje); i++) {
    if (fimContrato && ini > fimContrato) break;
    out.push(periodoAPartirDe(ini));
    ini = maisAnos(utc(desde), i + 1);
  }
  return out;
}

export function situacaoDoPeriodo(p: PeriodoBase, diasDireito: number, diasGozados: number, hoje: Date) {
  const h = utc(hoje);
  const saldo = Math.max(0, diasDireito - diasGozados);
  // Último dia para COMEÇAR o saldo e ainda terminar dentro do concessivo.
  const comecarAte = maisDias(utc(p.limite), -(Math.max(saldo, 1) - 1));
  const diasParaComecar = Math.round((comecarAte.getTime() - h.getTime()) / DIA);
  const diasParaLimite = Math.round((utc(p.limite).getTime() - h.getTime()) / DIA);
  let situacao: SituacaoFerias;
  if (saldo === 0) situacao = 'quitada';
  else if (utc(p.aquisitivoFim) >= h) situacao = 'em_aquisicao';
  else if (diasParaLimite < 0) situacao = 'vencida';
  else if (diasParaComecar <= DIAS_AVISO_FERIAS) situacao = 'a_vencer';
  else situacao = 'em_dia';
  return {
    saldo, situacao, comecarAte, diasParaComecar, diasParaLimite,
    /** Ainda não venceu, mas os dias que faltam já não cabem antes do limite. */
    naoCabeMais: situacao === 'a_vencer' && diasParaComecar < 0,
  };
}
