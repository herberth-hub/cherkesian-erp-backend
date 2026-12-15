import { Vetorizador, erroVetor, formatoChaveVetor } from './vetorizador';

type Chamada = { url: string; init: RequestInit };

function http(respostas: Array<{ status?: number; corpo?: string; headers?: Record<string, string> }>) {
  const chamadas: Chamada[] = [];
  const f = (async (url: string, init: RequestInit) => {
    chamadas.push({ url, init });
    const r = respostas.shift() ?? { status: 500 };
    return new Response(r.corpo ?? 'arquivo', { status: r.status ?? 200, headers: r.headers });
  }) as unknown as typeof fetch;
  return { f, chamadas };
}

describe('equipe: Eduardo vetoriza logos (Vectorizer.AI)', () => {
  it('sem chaves não está pronto e não chama a API', async () => {
    const { f, chamadas } = http([]);
    const v = new Vetorizador(() => undefined, f);
    expect(v.pronto).toBe(false);
    await expect(v.vetorizar(Buffer.from('x'), 'a.png', 'image/png', ['svg'])).rejects.toThrow('Faltam as chaves');
    expect(chamadas).toHaveLength(0);
  });

  it('1 formato: uma chamada production, Basic auth, sem guardar resultado', async () => {
    const { f, chamadas } = http([{ corpo: '<svg/>', headers: { 'X-Credits-Charged': '1' } }]);
    const v = new Vetorizador(() => undefined, f);
    v.definirChave('VECTORIZER_API_ID', 'id123');
    v.definirChave('VECTORIZER_API_SECRET', 'segredo-0123456789');
    const r = await v.vetorizar(Buffer.from('png'), 'logo.png', 'image/png', ['svg']);
    expect(r.arquivos).toEqual([{ formato: 'svg', arquivo: Buffer.from('<svg/>') }]);
    expect(r.creditosGastos).toBe(1);
    expect(chamadas[0].url).toBe('https://api.vectorizer.ai/api/v1/vectorize');
    expect((chamadas[0].init.headers as Record<string, string>).Authorization).toBe('Basic ' + Buffer.from('id123:segredo-0123456789').toString('base64'));
    const fd = chamadas[0].init.body as FormData;
    expect(fd.get('mode')).toBe('production');
    expect(fd.get('output.file_format')).toBe('svg');
    expect(fd.get('policy.retention_days')).toBeNull();
  });

  it('conta sem plano de API (402/1008): homologa em mode=test, um formato por chamada, sem custo', async () => {
    const semPlano = JSON.stringify({ error: { status: 402, code: 1008, message: 'No API plan' } });
    const { f, chamadas } = http([{ status: 402, corpo: semPlano }, { corpo: '<svg marca/>' }, { corpo: '%PDF marca' }]);
    const v = new Vetorizador(() => undefined, f);
    v.definirChave('VECTORIZER_API_ID', 'id123');
    v.definirChave('VECTORIZER_API_SECRET', 'segredo-0123456789');
    const r = await v.vetorizar(Buffer.from('png'), 'logo.png', 'image/png', ['svg', 'pdf']);
    expect(r.teste).toBe(true);
    expect(r.creditosGastos).toBe(0);
    expect(r.arquivos.map((a) => a.formato)).toEqual(['svg', 'pdf']);
    expect(chamadas.map((c) => (c.init.body as FormData).get('mode'))).toEqual(['production', 'test', 'test']);
    expect(chamadas.every((c) => c.url.endsWith('/vectorize'))).toBe(true);
  });

  it('outro 402 (sem crédito) não cai para o teste: avisa o erro', async () => {
    const { f, chamadas } = http([{ status: 402, corpo: JSON.stringify({ error: { code: 1011 } }) }]);
    const v = new Vetorizador(() => undefined, f);
    v.definirChave('VECTORIZER_API_ID', 'id123');
    v.definirChave('VECTORIZER_API_SECRET', 'segredo-0123456789');
    await expect(v.vetorizar(Buffer.from('png'), 'logo.png', 'image/png', ['svg'])).rejects.toThrow('Acabaram os créditos');
    expect(chamadas).toHaveLength(1);
  });

  it('svg + pdf: vetoriza uma vez e baixa o PDF pelo token (0,1 crédito)', async () => {
    const { f, chamadas } = http([
      { corpo: '<svg/>', headers: { 'X-Credits-Charged': '1', 'X-Image-Token': 'tok' } },
      { corpo: '%PDF', headers: { 'X-Credits-Charged': '0.1' } },
    ]);
    const v = new Vetorizador((k) => ({ VECTORIZER_API_ID: 'id123', VECTORIZER_API_SECRET: 'segredo-0123456789' } as Record<string, string>)[k], f);
    expect(v.origemChave('VECTORIZER_API_ID')).toBe('env');
    const r = await v.vetorizar(Buffer.from('png'), 'logo.png', 'image/png', ['svg', 'pdf']);
    expect(r.arquivos.map((a) => a.formato)).toEqual(['svg', 'pdf']);
    expect(r.creditosGastos).toBe(1.1);
    expect((chamadas[0].init.body as FormData).get('policy.retention_days')).toBe('1');
    expect(chamadas[1].url).toBe('https://api.vectorizer.ai/api/v1/download');
    const d = chamadas[1].init.body as FormData;
    expect([d.get('image.token'), d.get('output.file_format')]).toEqual(['tok', 'pdf']);
  });

  it('teste das chaves usa mode=test (não gasta crédito) e traduz o erro', async () => {
    const { f, chamadas } = http([{ status: 401, corpo: JSON.stringify({ error: { status: 401, code: 1004, message: 'The provided API Secret is incorrect' } }) }]);
    await expect(new Vetorizador(() => undefined, f).testar('id', 'errado-0123456789')).rejects.toThrow('recusou as chaves');
    expect((chamadas[0].init.body as FormData).get('mode')).toBe('test');
    expect(erroVetor(402, JSON.stringify({ error: { code: 1011 } }))).toMatch(/créditos/);
    expect(formatoChaveVetor('VECTORIZER_API_SECRET', 'com espaço aqui')).toMatch(/espaço/);
  });
});
