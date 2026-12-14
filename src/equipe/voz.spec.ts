import { VozEquipe, formatoChaveVoz, testarChaveVoz, textoParaFala } from './voz';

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

  it('chave colada na tela vale mais que a do Render e pode ser removida', () => {
    process.env.GOOGLE_TTS_API_KEY = 'AIza-do-render';
    const v = new VozEquipe();
    expect(v.origemChave('GOOGLE_TTS_API_KEY')).toBe('env');
    expect(v.origemChave('GROQ_API_KEY')).toBeNull();
    v.definirChave('GROQ_API_KEY', 'gsk_tela');
    expect(v.ouvinte).toBe('groq');
    expect(v.origemChave('GROQ_API_KEY')).toBe('erp');
    v.definirChave('GROQ_API_KEY', null);
    expect(v.podeOuvir).toBe(false);
  });

  it('formato: recusa chave trocada (Google no campo do Groq e vice-versa)', () => {
    expect(formatoChaveVoz('GROQ_API_KEY', 'gsk_' + 'a'.repeat(40))).toBeNull();
    expect(formatoChaveVoz('GROQ_API_KEY', 'AIza' + 'a'.repeat(35))).toMatch(/Groq/);
    expect(formatoChaveVoz('GOOGLE_TTS_API_KEY', 'AIza' + 'a'.repeat(35))).toBeNull();
    expect(formatoChaveVoz('GOOGLE_TTS_API_KEY', 'gsk_' + 'a'.repeat(40))).toMatch(/Google/);
  });

  it('teste da chave do Google explica API desativada e falta de faturamento', async () => {
    global.fetch = (async () => new Response(JSON.stringify({ error: { message: 'Cloud Text-to-Speech API has not been used in project 1 before or it is disabled.' } }), { status: 403 })) as unknown as typeof fetch;
    await expect(testarChaveVoz('GOOGLE_TTS_API_KEY', 'AIzaX')).rejects.toThrow('não está ativada');
    global.fetch = (async () => new Response(JSON.stringify({ error: { message: 'This API method requires billing to be enabled.' } }), { status: 403 })) as unknown as typeof fetch;
    await expect(testarChaveVoz('GOOGLE_TTS_API_KEY', 'AIzaX')).rejects.toThrow('faturamento');
    global.fetch = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch;
    await expect(testarChaveVoz('GROQ_API_KEY', 'gsk_x')).rejects.toThrow('recusou');
  });

  it('Groq: se o modelo turbo foi aposentado, transcreve com o whisper-large-v3', async () => {
    process.env.GROQ_API_KEY = 'gsk_x';
    const modelos: string[] = [];
    global.fetch = (async (_u: string, init: RequestInit) => {
      const m = String((init.body as FormData).get('model')); modelos.push(m);
      if (m === 'whisper-large-v3-turbo') return new Response(JSON.stringify({ error: { code: 'model_decommissioned', message: 'The model has been decommissioned' } }), { status: 400 });
      return new Response(JSON.stringify({ text: 'oi Paty' }), { status: 200 });
    }) as unknown as typeof fetch;
    await expect(new VozEquipe().transcrever(Buffer.from('x'))).resolves.toBe('oi Paty');
    expect(modelos).toEqual(['whisper-large-v3-turbo', 'whisper-large-v3']);
  });

  it('chave da OpenAI colada na tela: fala pela OpenAI (sem Google) e continua ouvindo pelo Groq', () => {
    const v = new VozEquipe();
    expect(formatoChaveVoz('OPENAI_API_KEY', 'sk-proj-' + 'a'.repeat(40))).toBeNull();
    expect(formatoChaveVoz('OPENAI_API_KEY', 'gsk_' + 'a'.repeat(40))).toMatch(/OpenAI/);
    v.definirChave('GROQ_API_KEY', 'gsk_tela');
    v.definirChave('OPENAI_API_KEY', 'sk-tela');
    expect(v.ouvinte).toBe('groq');
    expect(v.locutor).toBe('openai');
    v.definirChave('GROQ_API_KEY', null);
    v.definirChave('OPENAI_API_KEY', null);
    expect(v.podeFalar).toBe(false);
  });
});
