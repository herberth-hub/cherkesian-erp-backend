/**
 * DUPLICATA DESCONTADA (antecipação de recebível).
 *
 * Quando a HC desconta uma duplicata (Socred, FIDC, factoring), o dinheiro
 * entra no dia da operação — já líquido de juros, tarifa e IOF — e o cliente
 * passa a pagar DIRETO à instituição (conta escrow). O título fica aberto no
 * a receber só para acompanhar esse pagamento: se o cliente não pagar, a
 * instituição cobra da HC (regresso).
 *
 * Regra do Herberth (28/12/2026): ao puxar "o que tenho a receber" (semana,
 * fluxo de caixa, painel, assistente), esse valor NÃO pode aparecer como
 * dinheiro a entrar — já entrou. Aparece à parte, avisando que foi antecipado
 * e que será pago à instituição.
 */
export const NAO_ANTECIPADO = { antecipadoEm: null } as const;

export const AVISO_ANTECIPADO =
  'Duplicata já descontada (antecipada): o dinheiro já entrou e o cliente paga direto à instituição — não somar no a receber.';

type Tit = { valor: unknown; pago: unknown; antecipadoEm?: Date | null };

/** Soma do saldo em aberto dos títulos antecipados (para mostrar à parte). */
export function resumoAntecipados<T extends Tit>(titulos: T[]): { qtd: number; total: number; aviso: string } {
  const ant = titulos.filter((t) => t.antecipadoEm && Number(t.valor) - Number(t.pago) > 0.005);
  const total = ant.reduce((s, t) => s + (Number(t.valor) - Number(t.pago)), 0);
  return { qtd: ant.length, total: Number(total.toFixed(2)), aviso: AVISO_ANTECIPADO };
}
