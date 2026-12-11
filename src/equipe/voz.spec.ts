import { VozEquipe, textoParaFala } from './voz';

describe('voz da equipe', () => {
  const orig = global.fetch;
  const CHAVES = ['GROQ_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_TTS_API_KEY', 'EQUIPE_VOZ_FALAR'];
  let chamadas: Array<{ url: string; init: RequestInit }> = [];
  beforeEach(() => {
    for (const k of CHAVES) delete process.env[k];
    chamadas = [];
    global.fetch = (async (url: string, init: RequestInit) => {
      chamadas.push({ url, init });
      if (url.includes('/audio/transcriptions')) return new Response(JSON.stringify({ text: 'Paty, como está o PV116?' }), { status: 200 });
      if (url.includes('texttospeech')) return new Response(JSON.stringify({ audioContent: Buffer.from('OggS-google').toString('base64') }), { status: 200 });
      return new Response(new Uint8Array([79, 103, 103, 83]), { status: 200 }); // "OggS"
    }) as typeof fetch;
  });
  afterAll(() => { global.fetch = orig; for (const k of CHAVES) delete process.env[k]; });

  it('sem chave: não ouve nem fala (responde por texto)', () => {
    const v = new VozEquipe();
    expect([v.podeOuvir, v.podeFalar]).toEqual([false, false]);
  });

  it('prefere os gratuitos: Groq para ouvir e Google para falar', () => {
    process.env.OPENAI_API_KEY = 'sk';
    process.env.GROQ_API_KEY = 'gsk';
    process.env.GOOGLE_TTS_API_KEY = 'AIza';
    const v = new VozEquipe();
    expect([v.ouvinte, v.locutor]).toEqual(['groq', 'google']);
    process.env.EQUIPE_VOZ_FALAR = 'off';
    expect(v.locutor).toBeNull();
  });

  it('ouve pelo Groq (Whisper) em português', async () => {
    process.env.GROQ_API_KEY = 'gsk-teste';
    const t = await new VozEquipe().transcrever(Buffer.from('abc'), 'file_12.oga');
    expect(t).toBe('Paty, como está o PV116?');
    const fd = chamadas[0].init.body as FormData;
    expect(chamadas[0].url).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect((chamadas[0].init.headers as Record<string, string>).authorization).toBe('Bearer gsk-teste');
    expect(fd.get('model')).toBe('whisper-large-v3-turbo');
    expect(fd.get('language')).toBe('pt');
    expect((fd.get('file') as File).name).toBe('file_12.ogg');
  });

  it('fala pelo Google em OGG/Opus, com a voz do agente', async () => {
    process.env.GOOGLE_TTS_API_KEY = 'AIza-teste';
    const audio = await new VozEquipe().falar('• PV116: 6 fardos 📦\nSaída sexta.', 'pcp');
    expect(audio.toString()).toBe('OggS-google');
    const body = JSON.parse(String(chamadas[0].init.body));
    expect(chamadas[0].url).toContain('https://texttospeech.googleapis.com/v1/text:synthesize?key=AIza-teste');
    expect(body.voice).toEqual({ languageCode: 'pt-BR', name: 'pt-BR-Neural2-A' });
    expect(body.audioConfig.audioEncoding).toBe('OGG_OPUS');
    expect(body.input.text).toBe('PV116: 6 fardos. Saída sexta.');
  });

  it('sem Google, fala pela OpenAI em opus', async () => {
    process.env.OPENAI_API_KEY = 'sk-teste';
    const audio = await new VozEquipe().falar('oi', 'diretor');
    expect(audio.subarray(0, 4).toString()).toBe('OggS');
    const body = JSON.parse(String(chamadas[0].init.body));
    expect(chamadas[0].url).toBe('https://api.openai.com/v1/audio/speech');
    expect(body).toMatchObject({ voice: 'onyx', response_format: 'opus' });
  });

  it('texto falado: sem link, emoji e marcador', () => {
    expect(textoParaFala('Veja https://x.com/a ✅\n• item 1\n• item 2')).toBe('Veja. item 1. item 2');
  });

  it('limite do plano gratuito vira mensagem clara', async () => {
    process.env.GROQ_API_KEY = 'gsk';
    global.fetch = (async () => new Response(JSON.stringify({ error: { message: 'rate limit' } }), { status: 429 })) as unknown as typeof fetch;
    await expect(new VozEquipe().transcrever(Buffer.from('x'))).rejects.toThrow('limite/crédito esgotado');
  });
});
