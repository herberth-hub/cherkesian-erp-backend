import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Endereço público de rastreio de UMA peça (OP + tamanho) — é o que vai no QR da
 * etiqueta de lote. Pedido do Herberth (28/12/2026): o QR com texto puro abria
 * uma pesquisa no Google; o cliente tem de cair numa página com a foto e os
 * dados da peça, que ele possa ver e imprimir.
 *
 * A página é pública (quem tem a peça na mão não tem login), então o link leva
 * uma ASSINATURA: sem ela, ninguém percorre /rastreio/1, /rastreio/2… e lê as
 * OPs da fábrica inteira. A assinatura não expira — a etiqueta fica costurada
 * na roupa por anos.
 *
 *     https://portal.hcqualitycorp.com.br/api/v1/rastreio/667/G/Xk3...
 */

/** Tamanho vazio (peça sem grade) vira "_" no caminho. */
const TAM_VAZIO = '_';

export function segredoRastreio(): string {
  const s = process.env.RASTREIO_SEGREDO || process.env.JWT_SECRET || '';
  if (!s) throw new Error('Sem segredo para assinar o rastreio (RASTREIO_SEGREDO / JWT_SECRET).');
  return s;
}

export function baseRastreio(): string {
  return (process.env.PORTAL_URL || 'https://portal.hcqualitycorp.com.br').replace(/\/+$/, '');
}

function normTam(tamanho: string | null | undefined): string {
  return String(tamanho ?? '').trim().toUpperCase();
}

export function assinarRastreio(opId: number, tamanho: string | null | undefined, segredo: string): string {
  return createHmac('sha256', segredo).update(`rastreio|${opId}|${normTam(tamanho)}`).digest('base64url').slice(0, 12);
}

export function urlRastreio(opId: number, tamanho: string | null | undefined, segredo = segredoRastreio(), base = baseRastreio()): string {
  const t = normTam(tamanho);
  return `${base}/api/v1/rastreio/${opId}/${encodeURIComponent(t || TAM_VAZIO)}/${assinarRastreio(opId, t, segredo)}`;
}

/** Confere o link. Devolve a OP e o tamanho, ou null se a assinatura não bate. */
export function conferirRastreio(
  opIdTxt: string, tamTxt: string, assinatura: string, segredo = segredoRastreio(),
): { opId: number; tamanho: string } | null {
  const opId = Number(opIdTxt);
  if (!Number.isInteger(opId) || opId <= 0) return null;
  const tamanho = tamTxt === TAM_VAZIO ? '' : normTam(tamTxt);
  const certa = Buffer.from(assinarRastreio(opId, tamanho, segredo));
  const veio = Buffer.from(String(assinatura ?? ''));
  if (certa.length !== veio.length || !timingSafeEqual(certa, veio)) return null;
  return { opId, tamanho };
}
