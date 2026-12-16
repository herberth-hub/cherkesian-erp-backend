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
import { chaveOuEnv, chaveSalva, definirChaveSalva } from '../common/utils/chaves-salvas';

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
  fiscal: {
    openai: 'sage', google: { nome: 'pt-BR-Neural2-A', tom: -1, ritmo: 0.98 },
    jeito: 'Mulher, analista fiscal. Português do Brasil. Tom calmo, preciso e seguro, pronúncia clara de números.',
  },
  qualidade: {
    openai: 'nova', google: { nome: 'pt-BR-Neural2-C', tom: -2, ritmo: 0.96 },
    jeito: 'Mulher, auditora da qualidade. Português do Brasil. Tom sereno, imparcial e firme, pronúncia clara de números de pedido.',
  },
  ecommerce: {
    openai: 'alloy', google: { nome: 'pt-BR-Neural2-C', tom: 1, ritmo: 1.05 },
    jeito: 'Mulher, vendedora de loja online. Português do Brasil, sotaque paulista. Simpática, ágil e objetiva, pronúncia clara de preços e prazos.',
  },
};

const PROMPT_OUVIR = 'Conversa de fábrica de uniformes: pedido PV, OP, OC, expedição, PCP, malha, tecido, polo, calça, grade P M G GG, Paty, Ricardo, Eduardo, Júlia, Bia, Helena, Marina, auditoria, Mercado Livre, anúncio.';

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

/** Chaves de voz que o administrador pode colar na tela (valem mais que as do Render). */
export const CHAVES_VOZ = ['GROQ_API_KEY', 'GOOGLE_TTS_API_KEY', 'OPENAI_API_KEY'] as const;
export type ChaveVoz = (typeof CHAVES_VOZ)[number];

/** Confere o formato antes de gastar uma chamada: gsk_… (Groq) e AIza… (Google). */
export function formatoChaveVoz(nome: ChaveVoz, valor: string): string | null {
  const v = String(valor || '').trim();
  if (nome === 'GROQ_API_KEY' && !/^gsk_[A-Za-z0-9]{20,}$/.test(v)) return 'Isso não parece uma chave do Groq (começa com gsk_). Copie a chave inteira em console.groq.com › API Keys.';
  if (nome === 'OPENAI_API_KEY' && !/^sk-[A-Za-z0-9_-]{20,}$/.test(v)) return 'Isso não parece uma chave da OpenAI (começa com sk-). Copie a chave inteira em platform.openai.com › API keys.';
  if (nome === 'GOOGLE_TTS_API_KEY' && !/^AIza[0-9A-Za-z_-]{30,}$/.test(v)) return 'Isso não parece uma chave de API do Google (começa com AIza). Copie em console.cloud.google.com › APIs e serviços › Credenciais.';
  return null;
}

/**
 * Testa a chave de verdade antes de guardar: Groq lista os modelos; Google
 * sintetiza uma palavra (prova que a API Text-to-Speech está ativada e com faturamento).
 */
export async function testarChaveVoz(nome: ChaveVoz, valor: string): Promise<void> {
  if (nome === 'OPENAI_API_KEY') {
    const r = await fetch('https://api.openai.com/v1/models', { headers: { authorization: `Bearer ${valor}` }, signal: AbortSignal.timeout(20_000) });
    if (r.status === 401 || r.status === 403) throw new Error('A OpenAI recusou essa chave. Gere outra em platform.openai.com › API keys e cole de novo.');
    if (!r.ok) throw new Error(`A OpenAI não respondeu (HTTP ${r.status}). Tente de novo em instantes.`);
    return;
  }
  if (nome === 'GROQ_API_KEY') {
    const r = await fetch('https://api.groq.com/openai/v1/models', { headers: { authorization: `Bearer ${valor}` }, signal: AbortSignal.timeout(20_000) });
    if (r.status === 401 || r.status === 403) throw new Error('O Groq recusou essa chave. Gere outra em console.groq.com › API Keys e cole de novo.');
    if (!r.ok) throw new Error(`O Groq não respondeu (HTTP ${r.status}). Tente de novo em instantes.`);
    return;
  }
  const r = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(valor)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ input: { text: 'Ok.' }, voice: { languageCode: 'pt-BR', name: VOZES.pcp.google.nome }, audioConfig: { audioEncoding: 'OGG_OPUS' } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (r.ok) return;
  const j = (await r.json().catch(() => ({}))) as { error?: { message?: string; status?: string } };
  const m = String(j.error?.message || '');
  if (/billing/i.test(m)) throw new Error('O Google exige faturamento ativo no projeto (cartão cadastrado), mesmo dentro da cota grátis. Ative o faturamento no Google Cloud e salve de novo.');
  if (/has not been used|is disabled|SERVICE_DISABLED/i.test(m)) throw new Error('A API "Cloud Text-to-Speech" não está ativada nesse projeto. Ative em console.cloud.google.com › APIs e serviços › Biblioteca e salve de novo.');
  if (/API key not valid|API_KEY_INVALID/i.test(m) || r.status === 400) throw new Error('O Google recusou essa chave. Confira se copiou a chave inteira (começa com AIza).');
  throw new Error(`O Google recusou (HTTP ${r.status})${m ? ': ' + m.slice(0, 160) : ''}`);
}

export class VozEquipe {
  private env(k: string) { return chaveOuEnv(k); }

  /** Liga/desliga uma chave colada na tela (null = volta à do Render, se houver). */
  definirChave(nome: ChaveVoz, valor: string | null) {
    definirChaveSalva(nome, valor);
  }

  /** De onde vem cada chave: tela do ERP, Render, ou nenhuma. */
  origemChave(nome: ChaveVoz): 'erp' | 'env' | null {
    if (chaveSalva(nome)) return 'erp';
    return (process.env[nome] || '').trim() ? 'env' : null;
  }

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
    const enviar = (m: string) => {
      const fd = new FormData();
      fd.append('model', m);
      fd.append('language', 'pt');
      fd.append('prompt', PROMPT_OUVIR);
      fd.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/ogg' }), nome.replace(/\.oga$/i, '.ogg'));
      return fetch(url, { method: 'POST', headers: { authorization: `Bearer ${chave}` }, body: fd, signal: AbortSignal.timeout(90_000) });
    };
    let r = await enviar(modelo);
    // O Groq aposenta modelos de tempos em tempos: se o turbo sair do ar, cai no large v3.
    if (!r.ok && quem === 'groq' && modelo !== 'whisper-large-v3' && (r.status === 404 || r.status === 400)) {
      const j = (await r.clone().json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      if (j.error?.code === 'model_not_found' || j.error?.code === 'model_decommissioned' || /model/i.test(String(j.error?.message || ''))) r = await enviar('whisper-large-v3');
    }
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
