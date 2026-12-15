import { EquipeService } from './equipe.service';

/** "Todos on-line?": a equipe inteira já responde; o Ricardo passar a palavra fazia cada um falar 2x. */
describe('equipe: passar_a_palavra não repete quem já foi chamado', () => {
  function ferramenta(jaChamados?: string[]) {
    const config = { get: (k: string) => (k === 'EQUIPE_ROTINAS' ? 'off' : undefined) };
    const svc = new EquipeService({} as never, config as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const ctx = { persona: 'diretor', user: { usuario: 'admin', acesso: 'total', empresaId: 1 }, chatId: '-100', grupo: true, registro: [], jaChamados };
    const lista = (svc as unknown as { ferramentasDaEquipe: (c: unknown) => Array<{ def: { name: string }; run: (e: number, i: Record<string, unknown>) => Promise<Record<string, unknown>> }> }).ferramentasDaEquipe(ctx);
    const f = lista.find((x) => x.def.name === 'passar_a_palavra');
    if (!f) throw new Error('sem passar_a_palavra');
    return { f, svc };
  }

  afterEach(() => jest.useRealTimers());

  it('todos já chamados: não agenda ninguém', async () => {
    jest.useFakeTimers();
    const { f, svc } = ferramenta(['diretor', 'pcp', 'engenharia', 'atendente', 'fiscal']);
    const resp = jest.spyOn(svc as never, 'responder' as never).mockResolvedValue(undefined as never);
    const r = await f.run(1, { agentes: ['pcp', 'engenharia', 'atendente', 'fiscal'], pedido: 'status' });
    expect(r.aviso).toMatch(/já foram chamados/);
    await jest.runAllTimersAsync();
    expect(resp).not.toHaveBeenCalled();
  });

  it('só quem não foi chamado fala', async () => {
    jest.useFakeTimers();
    const { f, svc } = ferramenta(['diretor', 'pcp']);
    const resp = jest.spyOn(svc as never, 'responder' as never).mockResolvedValue(undefined as never);
    await f.run(1, { agentes: ['pcp', 'fiscal'], pedido: 'status' });
    await jest.runAllTimersAsync();
    expect(resp.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['fiscal']);
  });
});
