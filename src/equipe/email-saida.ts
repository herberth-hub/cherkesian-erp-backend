/**
 * E-MAIL DE SAÍDA da equipe virtual: o robô manda, pela conta SMTP do ERP, o
 * e-mail que alguém pediu no Telegram ("Ricardo, envia esse e-mail de cotação
 * pra Maria"). Aqui ficam só as regras puras — quem manda é o EquipeService.
 *
 * Fronteiras (pedido do Herberth em 18/12/2026, com estas travas):
 *  - só numa conversa com gente: rotina automática não manda e-mail;
 *  - execução disparada por e-mail de FORA nunca tem esta ferramenta
 *    (PROIBIDAS_NO_EMAIL) — senão um e-mail recebido poderia mandar outros;
 *  - poucos destinatários, endereço conferido, e o e-mail se apresenta como
 *    assistente virtual (quem recebe sabe que é um robô falando pela empresa).
 */

export const MAX_DESTINATARIOS = 5;
export const LIMITE_ANEXOS_BYTES = 20 * 1024 * 1024;

const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

/** "a@x.com; b@y.com.br, c" → válidos (sem repetir, em minúscula) e os que não são e-mail. */
export function destinatarios(raw: unknown): { ok: string[]; invalidos: string[] } {
  const lista = Array.isArray(raw) ? raw.map(String) : String(raw ?? '').split(/[,;\s]+/);
  const ok: string[] = [];
  const invalidos: string[] = [];
  for (const bruto of lista) {
    const e = bruto.trim().replace(/^<|>$/g, '').replace(/^mailto:/i, '').toLowerCase();
    if (!e) continue;
    if (!EMAIL.test(e)) invalidos.push(bruto.trim());
    else if (!ok.includes(e)) ok.push(e);
  }
  return { ok, invalidos };
}

/** Corpo do e-mail com a assinatura do assistente (se ele ainda não assinou). */
export function corpoComAssinatura(texto: string, apelido: string, cargo: string): string {
  const corpo = String(texto ?? '').replace(/\r\n/g, '\n').trim();
  const funcao = String(cargo ?? '').split(' — ')[0].trim();
  const assinatura = `${apelido}${funcao ? ` · ${funcao}` : ''}\nAssistente virtual · HC Quality Corporate`;
  const jaAssinou = corpo.split('\n').slice(-4).some((l) => /assistente virtual/i.test(l));
  return jaAssinou ? corpo : `${corpo}\n\n--\n${assinatura}`;
}

/** Nome de anexo seguro e único na lista (sem barra, sem repetir). */
export function nomeAnexo(nome: string, usados: Set<string>): string {
  const limpo = String(nome || 'anexo').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 120) || 'anexo';
  let n = limpo;
  for (let i = 2; usados.has(n.toLowerCase()); i++) n = limpo.replace(/(\.[^.]*)?$/, (ext) => `-${i}${ext}`);
  usados.add(n.toLowerCase());
  return n;
}
