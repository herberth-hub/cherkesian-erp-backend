import { MockupIaService } from './mockup-ia.service';

describe('mockup pelo Eduardo (fotos do Telegram)', () => {
  const antes = process.env.OPENAI_API_KEY;
  afterEach(() => { process.env.OPENAI_API_KEY = antes; jest.restoreAllMocks(); });

  it('padrão da casa: frente, costas e conjunto (lado a lado, paisagem), nessa ordem', async () => {
    process.env.OPENAI_API_KEY = 'sk-teste';
    const chamadas: Array<{ prompt: string; size: string; imagens: number }> = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (_u, init) => {
      const fd = init!.body as FormData;
      chamadas.push({ prompt: String(fd.get('prompt')), size: String(fd.get('size')), imagens: fd.getAll('image[]').length });
      return new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('png').toString('base64') }] }), { status: 200 });
    });
    const svc = new MockupIaService({} as never, {} as never);
    const r = await svc.gerarDeReferencias(1, [{ tipo: 'image/jpeg', bytes: Buffer.from('foto'), nome: 'foto' }, { tipo: 'application/pdf', bytes: Buffer.from('x'), nome: 'pdf' }], 'bordado no peito esquerdo');
    expect(r.map((x) => x.vista)).toEqual(['frente', 'costas', 'conjunto']);
    expect(chamadas).toHaveLength(3);
    expect(chamadas.map((c) => c.imagens)).toEqual([1, 1, 1]); // PDF fica de fora
    expect(chamadas[0].prompt).toContain('only the FRONT');
    expect(chamadas[1].prompt).toContain('only the BACK');
    expect(chamadas[2].prompt).toContain('side by side');
    expect(chamadas[2].size).toBe('1536x1024');
    expect(chamadas[0].size).not.toBe('1536x1024');
    expect(chamadas.every((c) => c.prompt.includes('bordado no peito esquerdo'))).toBe(true);
  });

  it('sem chave da OpenAI não chama nada', async () => {
    delete process.env.OPENAI_API_KEY;
    const f = jest.spyOn(global, 'fetch');
    await expect(new MockupIaService({} as never, {} as never).gerarDeReferencias(1, [{ tipo: 'image/png', bytes: Buffer.from('x'), nome: 'a' }])).rejects.toThrow('falta a chave da OpenAI');
    expect(f).not.toHaveBeenCalled();
  });
});
