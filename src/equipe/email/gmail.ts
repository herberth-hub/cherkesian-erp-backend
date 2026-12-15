/**
 * Gmail (Google Workspace) — SÓ LEITURA.
 *
 * O escopo pedido ao Google é `gmail.readonly`: com ele não dá para enviar,
 * apagar, mover nem marcar e-mail. Mesmo que o código tentasse, o Google recusa.
 * Resposta ao cliente sai pelo SMTP do ERP (EmailService), não por aqui.
 *
 * Sem biblioteca do Google: fetch puro nas APIs REST, para caber num falso nos testes.
 */

export const ESCOPO_GMAIL = 'https://www.googleapis.com/auth/gmail.readonly';
const OAUTH = 'https://oauth2.googleapis.com/token';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';

export interface CredenciaisOAuth { clientId: string; clientSecret: string; redirect: string }

export interface ResumoMensagem {
  id: string;
  threadId: string;
  de: string;
  /** Só o endereço de quem mandou (para responder). */
  deEmail: string;
  para: string;
  cc: string;
  entregueA: string;
  assunto: string;
  data: Date | null;
  snippet: string;
  messageIdHeader: string;
}

export interface AnexoGmail { nome: string; mimeType: string; tamanho: number; attachmentId?: string; dadosInline?: string }

export interface MensagemCompleta extends ResumoMensagem {
  texto: string;
  anexos: AnexoGmail[];
}

/** O que o serviço precisa do Gmail. Nos testes entra um falso, sem rede. */
export interface GmailApi {
  listar(accessToken: string, consulta: string, max: number): Promise<string[]>;
  resumo(accessToken: string, id: string): Promise<ResumoMensagem>;
  completa(accessToken: string, id: string): Promise<MensagemCompleta>;
  anexo(accessToken: string, msgId: string, a: AnexoGmail): Promise<Buffer>;
  perfil(accessToken: string): Promise<{ email: string }>;
}

export function urlAutorizacao(c: CredenciaisOAuth, state: string, loginHint?: string): string {
  const q = new URLSearchParams({
    client_id: c.clientId,
    redirect_uri: c.redirect,
    response_type: 'code',
    scope: ESCOPO_GMAIL,
    access_type: 'offline',
    // consent: garante o refresh_token mesmo se a conta já autorizou antes.
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
  });
  if (loginHint) q.set('login_hint', loginHint);
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + q.toString();
}

async function postForm(url: string, corpo: Record<string, string>): Promise<Record<string, unknown>> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(corpo).toString() });
  const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  // Nunca devolve o corpo inteiro no erro: pode conter token.
  if (!r.ok) throw new Error(`Google recusou (${r.status}${j.error ? ' · ' + String(j.error) : ''})`);
  return j;
}

export async function trocarCodigo(c: CredenciaisOAuth, code: string): Promise<{ refreshToken: string | null; accessToken: string; escopo: string }> {
  const j = await postForm(OAUTH, { code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: c.redirect, grant_type: 'authorization_code' });
  return { refreshToken: (j.refresh_token as string) ?? null, accessToken: String(j.access_token ?? ''), escopo: String(j.scope ?? '') };
}

export async function renovarAcesso(c: Pick<CredenciaisOAuth, 'clientId' | 'clientSecret'>, refreshToken: string): Promise<{ accessToken: string; expiraEm: number }> {
  const j = await postForm(OAUTH, { refresh_token: refreshToken, client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'refresh_token' });
  return { accessToken: String(j.access_token ?? ''), expiraEm: Date.now() + (Number(j.expires_in ?? 3600) - 120) * 1000 };
}

/** Desconectar: avisa o Google para invalidar o token (melhor esforço). */
export async function revogar(token: string): Promise<void> {
  await fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(token), { method: 'POST' }).catch(() => undefined);
}

type Parte = { mimeType?: string; filename?: string; headers?: Array<{ name: string; value: string }>; body?: { data?: string; size?: number; attachmentId?: string }; parts?: Parte[] };

const b64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

function cabecalho(h: Array<{ name: string; value: string }> | undefined, nome: string): string {
  return h?.find((x) => x.name.toLowerCase() === nome.toLowerCase())?.value ?? '';
}

export function enderecoDe(de: string): string {
  const m = /<([^>]+)>/.exec(de);
  return (m ? m[1] : de).trim().toLowerCase();
}

function montarResumo(j: { id: string; threadId: string; snippet?: string; internalDate?: string; payload?: Parte }): ResumoMensagem {
  const h = j.payload?.headers;
  const de = cabecalho(h, 'From');
  const data = j.internalDate ? new Date(Number(j.internalDate)) : null;
  return {
    id: j.id, threadId: j.threadId, de, deEmail: enderecoDe(de),
    para: cabecalho(h, 'To'), cc: cabecalho(h, 'Cc'), entregueA: cabecalho(h, 'Delivered-To'),
    assunto: cabecalho(h, 'Subject'), data, snippet: decodificarEntidades(j.snippet ?? ''),
    messageIdHeader: cabecalho(h, 'Message-ID') || cabecalho(h, 'Message-Id'),
  };
}

function decodificarEntidades(s: string): string {
  return s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
}

/** HTML → texto simples (o bastante para a IA ler o pedido). */
export function htmlParaTexto(html: string): string {
  return decodificarEntidades(
    html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  ).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}

/** Corpo em texto (prefere text/plain) e a lista de anexos de um payload do Gmail. */
export function corpoEAnexos(p: Parte | undefined): { texto: string; anexos: AnexoGmail[] } {
  let plano = '';
  let html = '';
  const anexos: AnexoGmail[] = [];
  const andar = (x: Parte | undefined) => {
    if (!x) return;
    if (x.filename) {
      anexos.push({ nome: x.filename, mimeType: x.mimeType ?? 'application/octet-stream', tamanho: Number(x.body?.size ?? 0), attachmentId: x.body?.attachmentId, dadosInline: x.body?.attachmentId ? undefined : x.body?.data });
    } else if (x.mimeType === 'text/plain' && x.body?.data && !plano) plano = b64url(x.body.data).toString('utf8');
    else if (x.mimeType === 'text/html' && x.body?.data && !html) html = b64url(x.body.data).toString('utf8');
    for (const y of x.parts ?? []) andar(y);
  };
  andar(p);
  return { texto: (plano || htmlParaTexto(html)).trim(), anexos };
}

/** Implementação real (rede). */
export class GmailRest implements GmailApi {
  private async get(token: string, caminho: string): Promise<Record<string, unknown>> {
    const r = await fetch(API + caminho, { headers: { authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error(`Gmail respondeu ${r.status}`);
    return (await r.json()) as Record<string, unknown>;
  }

  async listar(token: string, consulta: string, max: number): Promise<string[]> {
    const j = await this.get(token, `/messages?maxResults=${max}&q=${encodeURIComponent(consulta)}`);
    return ((j.messages as Array<{ id: string }>) ?? []).map((m) => m.id);
  }

  async resumo(token: string, id: string): Promise<ResumoMensagem> {
    const hs = ['From', 'To', 'Cc', 'Delivered-To', 'Subject', 'Message-ID'].map((h) => 'metadataHeaders=' + h).join('&');
    return montarResumo((await this.get(token, `/messages/${id}?format=metadata&${hs}`)) as never);
  }

  async completa(token: string, id: string): Promise<MensagemCompleta> {
    const j = (await this.get(token, `/messages/${id}?format=full`)) as { id: string; threadId: string; payload?: Parte };
    return { ...montarResumo(j as never), ...corpoEAnexos(j.payload) };
  }

  async anexo(token: string, msgId: string, a: AnexoGmail): Promise<Buffer> {
    if (a.dadosInline) return b64url(a.dadosInline);
    if (!a.attachmentId) return Buffer.alloc(0);
    const j = await this.get(token, `/messages/${msgId}/attachments/${a.attachmentId}`);
    return b64url(String(j.data ?? ''));
  }

  async perfil(token: string): Promise<{ email: string }> {
    const j = await this.get(token, '/profile');
    return { email: String(j.emailAddress ?? '').toLowerCase() };
  }
}
