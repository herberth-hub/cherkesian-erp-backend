/**
 * Cofre dos tokens dos robôs colados na tela "Equipe virtual".
 *
 * O token dá controle total do robô no Telegram: não fica em texto puro no banco.
 * AES-256-GCM com chave derivada de EQUIPE_COFRE_CHAVE (ou, na falta, do
 * JWT_SECRET do servidor). Trocar esse segredo torna os tokens salvos ilegíveis —
 * aí é só colar de novo na tela.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

function chave(): Buffer {
  const base = (process.env.EQUIPE_COFRE_CHAVE || process.env.JWT_SECRET || '').trim();
  if (!base) throw new Error('servidor sem EQUIPE_COFRE_CHAVE/JWT_SECRET para cifrar o token');
  return createHash('sha256').update('cherkesian-equipe-cofre:' + base).digest();
}

export function cifrar(texto: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', chave(), iv);
  const corpo = Buffer.concat([c.update(texto, 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), corpo]).toString('base64');
}

export function decifrar(guardado: string): string {
  if (!guardado.startsWith('v1:')) throw new Error('formato desconhecido');
  const b = Buffer.from(guardado.slice(3), 'base64');
  const d = createDecipheriv('aes-256-gcm', chave(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

/** Formato do token do @BotFather: "<id numérico>:<35 caracteres>". */
export function pareceTokenTelegram(t: string): boolean {
  return /^\d{6,12}:[A-Za-z0-9_-]{30,}$/.test(t);
}
