/**
 * Cliente mínimo da Bot API do Telegram (só o que a equipe usa), via fetch.
 * O token nunca aparece em log nem em mensagem de erro.
 */
import { createHash } from 'crypto';

const API = 'https://api.telegram.org';

export interface TgUser { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string }
export interface TgChat { id: number; type: 'private' | 'group' | 'supergroup' | 'channel'; title?: string }
export interface TgPhoto { file_id: string; file_size?: number; width?: number; height?: number }
export interface TgDocument { file_id: string; file_name?: string; mime_type?: string; file_size?: number }
export interface TgMessage {
  message_id: number;
  from?: TgUser;
  chat: TgChat;
  date: number;
  text?: string;
  caption?: string;
  photo?: TgPhoto[];
  document?: TgDocument;
  voice?: { file_id: string; duration?: number };
  audio?: { file_id: string; file_name?: string; duration?: number };
  reply_to_message?: TgMessage;
  media_group_id?: string;
  /** Interno: fotos/arquivos mandados em sequência, juntados numa mensagem só. */
  agrupadas?: TgMessage[];
}
export interface TgUpdate { update_id: number; message?: TgMessage }

/** Segredo do webhook derivado do token: o Telegram manda no cabeçalho e só quem tem o token sabe. */
export function segredoWebhook(token: string): string {
  return createHash('sha256').update('cherkesian-equipe:' + token).digest('hex').slice(0, 48);
}

/**
 * Falha de REDE (o pedido nem chegou ao Telegram: "fetch failed", conexão caiu)
 * tenta de novo até 2 vezes. Resposta de erro do Telegram não repete.
 */
export async function comRede<T>(fazer: () => Promise<T>, esperas = [1000, 3000]): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fazer();
    } catch (e) {
      const rede = e instanceof TypeError || /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket/i.test(String((e as Error)?.message) + String((e as { cause?: unknown })?.cause ?? ''));
      if (!rede || i >= esperas.length) throw e;
      await new Promise((r) => setTimeout(r, esperas[i]));
    }
  }
}

export class TelegramBot {
  constructor(private readonly token: string) {}

  /** Segredo que o Telegram manda no webhook deste robô. */
  get segredo(): string { return segredoWebhook(this.token); }

  private async chamar<T = unknown>(metodo: string, corpo: Record<string, unknown>): Promise<T> {
    const r = await comRede(() => fetch(`${API}/bot${this.token}/${metodo}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(30000),
    }));
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
    if (!j.ok) throw new Error(`Telegram ${metodo}: ${j.description || 'HTTP ' + r.status}`);
    return j.result as T;
  }

  eu() { return this.chamar<TgUser>('getMe', {}); }

  enviar(chatId: string | number, texto: string, responderA?: number) {
    return this.chamar<TgMessage>('sendMessage', {
      chat_id: chatId,
      text: texto,
      ...(responderA ? { reply_parameters: { message_id: responderA, allow_sending_without_reply: true } } : {}),
      link_preview_options: { is_disabled: true },
    });
  }

  /** Nota de voz (OGG/Opus). Legenda até 1024 caracteres. */
  async enviarVoz(chatId: string | number, audio: Buffer, legenda?: string, responderA?: number) {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('voice', new Blob([new Uint8Array(audio)], { type: 'audio/ogg' }), 'voz.ogg');
    if (legenda) fd.append('caption', legenda.slice(0, 1024));
    if (responderA) fd.append('reply_parameters', JSON.stringify({ message_id: responderA, allow_sending_without_reply: true }));
    const r = await comRede(() => fetch(`${API}/bot${this.token}/sendVoice`, { method: 'POST', body: fd, signal: AbortSignal.timeout(60000) }));
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!j.ok) throw new Error(`Telegram sendVoice: ${j.description || 'HTTP ' + r.status}`);
  }

  /** Arquivo (PDF, planilha) no chat. Legenda até 1024 caracteres. */
  async enviarArquivo(chatId: string | number, arquivo: Buffer, nome: string, tipo: string, legenda?: string, responderA?: number) {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('document', new Blob([new Uint8Array(arquivo)], { type: tipo }), nome);
    if (legenda) fd.append('caption', legenda.slice(0, 1024));
    if (responderA) fd.append('reply_parameters', JSON.stringify({ message_id: responderA, allow_sending_without_reply: true }));
    const r = await comRede(() => fetch(`${API}/bot${this.token}/sendDocument`, { method: 'POST', body: fd, signal: AbortSignal.timeout(60000) }));
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!j.ok) throw new Error(`Telegram sendDocument: ${j.description || 'HTTP ' + r.status}`);
  }

  gravando(chatId: string | number) {
    return this.chamar('sendChatAction', { chat_id: chatId, action: 'record_voice' }).catch(() => undefined);
  }

  digitando(chatId: string | number) {
    return this.chamar('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => undefined);
  }

  configurarWebhook(url: string) {
    return this.chamar('setWebhook', { url, secret_token: segredoWebhook(this.token), allowed_updates: ['message'], drop_pending_updates: true });
  }

  /** Baixa um arquivo enviado no chat (foto/PDF/planilha) e devolve em base64. Até 15 MB. */
  async baixar(fileId: string): Promise<{ base64: string; caminho: string }> {
    const f = await this.chamar<{ file_path?: string; file_size?: number }>('getFile', { file_id: fileId });
    if (!f.file_path) throw new Error('Arquivo indisponível no Telegram.');
    if ((f.file_size ?? 0) > 15 * 1024 * 1024) throw new Error('Arquivo maior que 15 MB.');
    const r = await fetch(`${API}/file/bot${this.token}/${f.file_path}`, { signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error('Falha ao baixar o arquivo do Telegram.');
    return { base64: Buffer.from(await r.arrayBuffer()).toString('base64'), caminho: f.file_path };
  }
}
