/**
 * VOZ DA EQUIPE — os agentes ouvem áudio e respondem em áudio ("tipo o Jarvis").
 *
 * O Claude não ouve nem fala; isso fica com serviços de voz, escolhidos pela
 * chave que estiver no servidor (a primeira que existir vale):
 *
 *   OUVIR (áudio → texto)
 *     GROQ_API_KEY    Groq, Whisper large v3 turbo — plano GRATUITO com limite diário
 *     OPENAI_API_KEY  OpenAI gpt-4o-transcribe — pago por minuto
 *
 *   FALAR (texto → nota de voz)
 *     GOOGLE_TTS_API_KEY  Google Cloud Text-to-Speech — tem cota mensal gratuita
 *     OPENAI_API_KEY      OpenAI gpt-4o-mini-tts — pago por minuto
 *
 * Sem nenhuma chave de fala, o agente responde por texto (nada quebra).
 * EQUIPE_VOZ_FALAR=off desliga a fala mesmo com chave.
 * O áudio do Telegram é OGG/Opus e a nota de voz precisa ser OGG/Opus: os dois
 * provedores de fala devolvem esse formato direto.
 */
import { PersonaId } from './personas';

/** Voz e jeito de falar de cada agente, por provedor. */
export const VOZES: Record<PersonaId, { openai: string; jeito: string; google: { nome: string; tom: number; ritmo: number } }> = {
  diretor: {
    openai: 'onyx', google: { nome: 'pt-BR-Neural2-B', tom: -2, ritmo: 0.95 },
    jeito: 'Homem, diretor experiente. Português do Brasil, sotaque paulista. Voz grave, calma e segura, ritmo firme, tom de quem resolve.',
  },
  pcp: {
    openai: 'coral', google: { nome: 'pt-BR-Neural2-A', tom: 1, ritmo: 1.08 },
    jeito: 'Mulher, coordenadora de produção. Português do Brasil, sotaque paulista. Prática, animada e direta, ritmo ágil.',
  },
  engenharia: {
    openai: 'ash', google: { nome: 'pt-BR-Neural2-B', tom: 2, ritmo: 1.0 },
    jeito: 'Homem, engenheiro têxtil. Português do Brasil. Tom técnico, tranquilo e didático, pronúncia clara de números e medidas.',
  },
  atendente: {
    openai: 'shimmer', google: { nome: 'pt-BR-Neural2-C', tom: 2, ritmo: 1.02 },
    jeito: 'Mulher, atendente simpática. Português do Brasil. Tom acolhedor, sorridente e claro.',
  },
};

const PROMPT_OUVIR = 'Conversa de fábrica de uniformes: pedido PV, OP, OC, expedição, PCP, malha, tecido, polo, calça, grade P M G GG, Paty, Ricardo, Eduardo, Júlia.';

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

type Ouvido = 'groq' | 'openai';
type Falado = 'google' | 'openai';

export class VozEquipe {
  private env(k: string) { return (process.env[k] || '').trim(); }

  /** Quem transcreve (null = não ouve). */
  get ouvinte(): Ouvido | null {
    if (this.env('GROQ_API_KEY')) return 'groq';
    if (this.env('OPENAI_API_KEY')) return 'openai';
    return null;
  }

  /** Quem fala (null = responde só por texto). */
  get locutor(): Falado | null {
    if (this.env('EQUIPE_VOZ_FALAR').toLowerCase() === 'off') return null;
    if (this.env('GOOGLE_TTS_API_KEY')) return 'google';
    if (this.env('OPENAI_API_KEY')) return 'openai';
    return null;
  }

  get podeOuvir() { return this.ouvinte !== null; }
  get podeFalar() { return this.locutor !== null; }

  private async erro(r: Response, oQue: string): Promise<never> {
    const j = (await r.json().catch(() => ({}))) as { error?: { message?: string; code?: string | number } };
    if (r.status === 401 || r.status === 403) throw new Error(`${oQue}: chave recusada (HTTP ${r.status})`);
    if (r.status === 429 || j.error?.code === 'insufficient_quota') throw new Error(`${oQue}: limite/crédito esgotado`);
    throw new Error(`${oQue}: ${j.error?.message || 'HTTP ' + r.status}`);
  }

  /** Áudio (OGG/Opus do Telegram) → texto em português. */
  async transcrever(audio: Buffer, nome = 'audio.ogg'): Promise<string> {
    const quem = this.ouvinte;
    if (!quem) throw new Error('sem serviço de transcrição configurado');
    const [url, chave, modelo] = quem === 'groq'
      ? ['https://api.groq.com/openai/v1/audio/transcriptions', this.env('GROQ_API_KEY'), this.env('GROQ_STT_MODEL') || 'whisper-large-v3-turbo']
      : ['https://api.openai.com/v1/audio/transcriptions', this.env('OPENAI_API_KEY'), this.env('OPENAI_STT_MODEL') || 'gpt-4o-transcribe'];
    const fd = new FormData();
    fd.append('model', modelo);
    fd.append('language', 'pt');
    fd.append('prompt', PROMPT_OUVIR);
    fd.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/ogg' }), nome.replace(/\.oga$/i, '.ogg'));
    const r = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${chave}` }, body: fd, signal: AbortSignal.timeout(90_000) });
    if (!r.ok) await this.erro(r, `transcrição (${quem})`);
    const j = (await r.json()) as { text?: string };
    return String(j.text ?? '').trim();
  }

  /** Texto → nota de voz (OGG/Opus) na voz do agente. */
  async falar(texto: string, persona: PersonaId): Promise<Buffer> {
    const quem = this.locutor;
    if (!quem) throw new Error('sem serviço de fala configurado');
    const v = VOZES[persona];
    const fala = textoParaFala(texto);
    if (quem === 'google') {
      const r = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(this.env('GOOGLE_TTS_API_KEY'))}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          input: { text: fala },
          voice: { languageCode: 'pt-BR', name: v.google.nome },
          audioConfig: { audioEncoding: 'OGG_OPUS', pitch: v.google.tom, speakingRate: v.google.ritmo },
        }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!r.ok) await this.erro(r, 'voz (google)');
      const j = (await r.json()) as { audioContent?: string };
      if (!j.audioContent) throw new Error('voz (google): resposta sem áudio');
      return Buffer.from(j.audioContent, 'base64');
    }
    const r = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.env('OPENAI_API_KEY')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: this.env('OPENAI_TTS_MODEL') || 'gpt-4o-mini-tts', voice: v.openai, input: fala, instructions: v.jeito, response_format: 'opus' }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!r.ok) await this.erro(r, 'voz (openai)');
    return Buffer.from(await r.arrayBuffer());
  }
}
