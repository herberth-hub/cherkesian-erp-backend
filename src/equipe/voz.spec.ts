import { VozEquipe, textoParaFala } from './voz';

describe('voz da equipe (OpenAI)', () => {
  const orig = global.fetch;
  let chamadas: Array<{ url: string; init: RequestInit }> = [];
  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'sk-teste';
    chamadas = [];
    global.fetch = (async (url: string, init: RequestInit) => {
      chamadas.push({ url, init });
      if (url.endsWith('/audio/transcriptions')) return new Response(JSON.stringify({ text: 'Paty, como está o PV116?' }), { status: 200 });
      return new Response(new Uint8Array([79, 103, 103, 83]), { status: 200 }); // "OggS"
    }) as typeof fetch;
  });
  afterAll(() => { global.fetch = orig; delete process.env.OPENAI_API_KEY; });

  it('sem chave não está configurada', () => {
    delete process.env.OPENAI_API_KEY;
    expect(new VozEquipe().configurada).toBe(false);
  });

  it('ouve: manda o OGG do Telegram em português para a transcrição', async () => {
    const t = await new VozEquipe().transcrever(Buffer.from('abc'), 'file_12.oga');
    expect(t).toBe('Paty, como está o PV116?');
    const fd = chamadas[0].init.body as FormData;
    expect(chamadas[0].url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(fd.get('language')).toBe('pt');
    expect(fd.get('model')).toBe('gpt-4o-transcribe');
    expect((fd.get('file') as File).name).toBe('file_12.ogg');
  });

  it('fala: cada agente com a sua voz, em opus (nota de voz do Telegram)', async () => {
    const audio = await new VozEquipe().falar('• PV116: 6 fardos 📦\nSaída sexta.', 'pcp');
    expect(audio.subarray(0, 4).toString()).toBe('OggS');
    const body = JSON.parse(String(chamadas[0].init.body));
    expect(chamadas[0].url).toBe('https://api.openai.com/v1/audio/speech');
    expect(body).toMatchObject({ model: 'gpt-4o-mini-tts', voice: 'coral', response_format: 'opus' });
    expect(body.input).toBe('PV116: 6 fardos. Saída sexta.');
  });

  it('texto falado: sem link, emoji e marcador', () => {
    expect(textoParaFala('Veja https://x.com/a ✅\n• item 1\n• item 2')).toBe('Veja. item 1. item 2');
  });

  it('erro de crédito vira mensagem clara', async () => {
    global.fetch = (async () => new Response(JSON.stringify({ error: { code: 'insufficient_quota' } }), { status: 429 })) as unknown as typeof fetch;
    await expect(new VozEquipe().falar('oi', 'diretor')).rejects.toThrow('OpenAI sem crédito');
  });
});
