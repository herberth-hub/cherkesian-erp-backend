/**
 * VOZ DA EQUIPE — os agentes ouvem áudio e respondem em áudio ("tipo o Jarvis").
 *
 * O Claude não ouve nem fala; quem faz isso é a OpenAI, com a MESMA chave do
 * Mockup com IA (OPENAI_API_KEY):
 *   - ouvir: /v1/audio/transcriptions (o áudio do Telegram é OGG/Opus, aceito direto)
 *   - falar: /v1/audio/speech em "opus" (OGG/Opus, o formato da nota de voz do Telegram)
 *
 * Variáveis (opcionais): OPENAI_STT_MODEL (padrão gpt-4o-transcribe),
 * OPENAI_TTS_MODEL (padrão gpt-4o-mini-tts). Sem chave, a equipe segue só no texto.
 */
import { PersonaId } from './personas';

const API = 'https://api.openai.com/v1';

/** Voz e jeito de falar de cada agente. */
export const VOZES: Record<PersonaId, { voz: string; jeito: string }> = {
  diretor: { voz: 'onyx', jeito: 'Homem, diretor experiente. Português do Brasil, sotaque paulista. Voz grave, calma e segura, ritmo firme, tom de quem resolve.' },
  pcp: { voz: 'coral', jeito: 'Mulher, coordenadora de produção. Português do Brasil, sotaque paulista. Prática, animada e direta, ritmo ágil.' },
  engenharia: { voz: 'ash', jeito: 'Homem, engenheiro têxtil. Português do Brasil. Tom técnico, tranquilo e didático, pronúncia clara de números e medidas.' },
  atendente: { voz: 'shimmer', jeito: 'Mulher, atendente simpática. Português do Brasil. Tom acolhedor, sorridente e claro.' },
};

/** Texto da fala: sem marcadores de lista, sem emoji, sem pedaço de URL. Até ~2.500 caracteres. */
export function textoParaFala(s: string): string {
  return String(s || '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[•*#_`>]/g, ' ')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/\s*\n+\s*/g, '. ')
    .replace(/\.\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 2500);
}

export class VozEquipe {
  private get chave() { return (process.env.OPENAI_API_KEY || '').trim(); }
  private get modeloOuvir() { return (process.env.OPENAI_STT_MODEL || 'gpt-4o-transcribe').trim(); }
  private get modeloFalar() { return (process.env.OPENAI_TTS_MODEL || 'gpt-4o-mini-tts').trim(); }

  get configurada(): boolean { return !!this.chave; }

  private async erro(r: Response, oQue: string): Promise<never> {
    const j = (await r.json().catch(() => ({}))) as { error?: { message?: string; code?: string } };
    if (r.status === 401) throw new Error('chave da OpenAI recusada');
    if (j.error?.code === 'insufficient_quota') throw new Error('OpenAI sem crédito');
    throw new Error(`${oQue}: ${j.error?.message || 'HTTP ' + r.status}`);
  }

  /** Áudio (OGG/Opus do Telegram) → texto em português. */
  async transcrever(audio: Buffer, nome = 'audio.ogg'): Promise<string> {
    const fd = new FormData();
    fd.append('model', this.modeloOuvir);
    fd.append('language', 'pt');
    fd.append('prompt', 'Conversa de fábrica de uniformes: pedido PV, OP, OC, expedição, PCP, malha, tecido, polo, calça, grade P M G GG, Paty, Ricardo, Eduardo, Júlia.');
    fd.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/ogg' }), nome.replace(/\.oga$/i, '.ogg'));
    const r = await fetch(`${API}/audio/transcriptions`, {
      method: 'POST', headers: { authorization: `Bearer ${this.chave}` }, body: fd, signal: AbortSignal.timeout(90_000),
    });
    if (!r.ok) await this.erro(r, 'transcrição');
    const j = (await r.json()) as { text?: string };
    return String(j.text ?? '').trim();
  }

  /** Texto → nota de voz (OGG/Opus) na voz do agente. */
  async falar(texto: string, persona: PersonaId): Promise<Buffer> {
    const v = VOZES[persona];
    const r = await fetch(`${API}/audio/speech`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.chave}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: this.modeloFalar, voice: v.voz, input: textoParaFala(texto), instructions: v.jeito, response_format: 'opus' }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!r.ok) await this.erro(r, 'voz');
    return Buffer.from(await r.arrayBuffer());
  }
}
