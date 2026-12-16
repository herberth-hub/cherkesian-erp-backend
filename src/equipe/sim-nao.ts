/**
 * "Permita que eles tenham discernimento da confirmação e da negação, pra eu não
 * ter que escrever exatamente o que precisam" (Herberth, 16/12/2026).
 *
 * Quando um robô posta um pedido de confirmação com código ("EMITIR NF 1234",
 * "ENVIAR ORÇAMENTO 123456", "INCLUIR CONTA 123456", "ENTRADA NF 123456 …"),
 * a resposta natural da PESSOA ("sim", "pode", "manda", "não", "já tá pago no
 * pix") vira o comando completo. Continua sendo lida da mensagem da pessoa,
 * nunca da IA, e o serviço de cada código ainda confere permissão e validade.
 */
export type Pendencia = { tipo: 'nf' | 'orcamento' | 'conta' | 'entrada' | 'ml'; codigo: string; em: number };

export const PENDENCIA_VALE_MS = 30 * 60_000;

const sem = (s: string) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Código de confirmação que o robô acabou de postar (o último do texto). */
export function pendenciaNoTexto(texto: string, agora = Date.now()): Pendencia | null {
  const t = sem(texto);
  const achados: Array<{ i: number; p: Pendencia }> = [];
  for (const [re, tipo] of [
    [/\bemitir\s+nf\s+(\d{4})\b/g, 'nf'],
    [/\benviar\s+orcamento\s+(\d{6})\b/g, 'orcamento'],
    [/\bincluir\s+conta\s+(\d{6})\b/g, 'conta'],
    [/\bentrada\s+nf\s+(\d{6})\b/g, 'entrada'],
    [/\bconfirmar\s+ml\s+(\d{6})\b/g, 'ml'],
  ] as const) {
    for (const m of t.matchAll(re)) achados.push({ i: m.index ?? 0, p: { tipo, codigo: m[1], em: agora } });
  }
  return achados.sort((a, b) => b.i - a.i)[0]?.p ?? null;
}

const NEGA = /^(?:nao|n|nops?|negativo|cancela(?:r)?|cancelado|espera|aguarda|para|pare|ainda nao|nao pode|nao manda|nao emite|nao faz|deixa|deixa pra la|esquece|melhor nao)\b|^(?:👎|❌|🚫)/u;
const AFIRMA = /^(?:sim|s|ss|isso|isso ai|pode|pode sim|pode ir|pode mandar|pode emitir|pode fazer|pode seguir|pode lancar|manda|mande|envia|envie|emite|emita|faz|faca|segue|siga|vai|vamos|bora|ok|okay|okey|blz|beleza|certo|correto|confirmo|confirmado|confirma|confirmar|autorizo|autorizado|aprovado|aprovo|aprova|liberado|libera|fechado|positivo|perfeito|show|claro|com certeza|de acordo|tudo certo|uhum|aham)\b|^(?:👍|✅|👌|🆗|✔)/u;

/** "sim" | "nao" | null (null = não é uma resposta de sim/não, segue o fluxo normal). */
export function respostaSimNao(texto: string): 'sim' | 'nao' | null {
  const t = sem(texto).replace(/[!.,;:?]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.split(' ').length > 12) return null; // resposta longa é conversa, não confirmação
  if (NEGA.test(t)) return 'nao';
  // 'sim, mas não…' é ambíguo: vai para a conversa normal (o agente pergunta).
  if (AFIRMA.test(t)) return /\bnao\b/.test(t) ? null : 'sim';
  return null;
}

/** Entrada de NF: a resposta precisa dizer se está paga (e como). */
function respostaEntrada(texto: string): { pago: boolean; resto: string } | null {
  const t = sem(texto).trim();
  const aPagar = /\b(a pagar|vai pagar|nao (?:foi )?pag[oa]|ainda nao|em aberto|boleto|fatura|prazo|vence|vencimento)\b/.exec(t);
  if (aPagar) return { pago: false, resto: t.replace(/\b(a pagar|vai pagar|nao (?:foi )?pag[oa]|ainda nao|em aberto|ja|foi|esta|ta)\b/g, ' ') };
  const pago = /\b(pago|paga|paguei|pagamos|quitad[oa]|ja (?:foi )?pag[oa]|foi pag[oa])\b/.exec(t);
  if (pago) return { pago: true, resto: t.replace(/\b(pago|paga|paguei|pagamos|quitad[oa]|ja|foi|esta|ta|sim|no|na|via|com|por)\b/g, ' ') };
  return null;
}

/**
 * Traduz a resposta da pessoa no comando completo do código pendente.
 * { comando } = executar; { nao: true } = pessoa negou; null = não era sobre isso.
 */
export function traduzirResposta(p: Pendencia, texto: string): { comando: string } | { nao: true } | null {
  if (p.tipo === 'entrada') {
    const e = respostaEntrada(texto);
    if (e) {
      const forma = e.resto.replace(/\s+/g, ' ').trim();
      return { comando: `ENTRADA NF ${p.codigo} ${e.pago ? 'PAGO' : 'A PAGAR'} ${forma}`.trim() };
    }
    return respostaSimNao(texto) === 'nao' ? { nao: true } : null;
  }
  const r = respostaSimNao(texto);
  if (r === 'nao') return { nao: true };
  if (r !== 'sim') return null;
  const base = { nf: 'EMITIR NF', orcamento: 'ENVIAR ORCAMENTO', conta: 'INCLUIR CONTA', ml: 'CONFIRMAR ML' }[p.tipo];
  // Canal do orçamento ("manda por whatsapp") segue junto.
  const canal = p.tipo === 'orcamento' ? (/\bwhats|zap\b/i.test(sem(texto)) ? ' whatsapp' : /\be-?mail\b/i.test(sem(texto)) ? ' email' : '') : '';
  return { comando: `${base} ${p.codigo}${canal}` };
}

export const REGRA_NAO_REPETIR =
  '- NÃO REPITA: se você já perguntou ou ofereceu algo e a pessoa respondeu, não pergunte/ofereça de novo: aja com a resposta. Se a mesma ferramenta deu o mesmo erro duas vezes, pare de tentar, diga em UMA frase o motivo exato e o caminho real (tela do ERP ou quem tem a permissão). Nunca diga que um colega tem um acesso que você não sabe que ele tem, e não finja chamar colega escrevendo o nome dele: daqui só o Ricardo delega.';

export const REGRA_SIM_NAO =
  '- SIM E NÃO: entenda pelo sentido ("sim", "pode", "ok", "manda", "beleza", "confirmo", 👍 = SIM; "não", "espera", "cancela" = NÃO). Se a pessoa já concordou, SIGA: nunca peça para ela repetir uma palavra exata ("Confirmo") ou digitar o código — o sistema já entende a resposta curta logo depois do pedido de confirmação.';
