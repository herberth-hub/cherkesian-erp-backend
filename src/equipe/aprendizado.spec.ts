import { EquipeService } from './equipe.service';

/**
 * "Os robôs têm que aprender com o tempo" (Herberth, 15/12/2026): correção do
 * dono vira regra guardada e entra no prompt de todas as conversas seguintes.
 * Banco FALSO.
 */
function montar() {
  const linhas: Array<{ id: number; chatId: string; chave: string | null; texto: string; agente: string | null }> = [];
  const prisma = {
    equipeMensagem: {
      create: jest.fn(async ({ data }: { data: { chatId: string; chave?: string; texto: string; agente?: string } }) => {
        linhas.push({ id: linhas.length + 1, chatId: data.chatId, chave: data.chave ?? null, texto: data.texto, agente: data.agente ?? null });
        return {};
      }),
      findMany: jest.fn(async ({ where }: { where: { chatId: { in: string[] } } }) => linhas.filter((l) => where.chatId.in.includes(l.chatId)).sort((a, b) => a.id - b.id)),
      update: jest.fn(async ({ where, data }: { where: { id: number }; data: { chatId: string; chave: string } }) => {
        const l = linhas.find((x) => x.id === where.id)!;
        Object.assign(l, data);
        return l;
      }),
    },
  };
  const config = { get: (k: string) => ({ EQUIPE_ROTINAS: 'off', EQUIPE_DONOS: 'herberth' } as Record<string, string>)[k] };
  const svc = new EquipeService(prisma as never, config as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  const priv = svc as unknown as {
    ferramentasDaEquipe(ctx: unknown): Array<{ def: { name: string }; run: (e: number, i: Record<string, unknown>) => Promise<Record<string, unknown>> }>;
    aprendizados(p: string): Promise<Array<{ texto: string; para: string }>>;
  };
  const ctx = (persona: string, usuario: string, acesso = 'total') => ({ persona, user: { sub: 1, usuario, nome: usuario, acesso, empresaId: 1 }, chatId: '-5', grupo: true, registro: [] as string[] });
  const tool = (c: unknown, nome: string) => priv.ferramentasDaEquipe(c).find((t) => t.def.name === nome);
  return { priv, linhas, ctx, tool };
}

describe('aprendizados da equipe', () => {
  it('o dono ensina: vale para o agente (e "equipe" para todos); outro agente não vê o do colega', async () => {
    const { priv, ctx, tool } = montar();
    const edu = ctx('engenharia', 'herberth');
    await tool(edu, 'guardar_aprendizado')!.run(1, { regra: 'Mockup: copiar toda aplicação na posição e cores da foto; nunca acrescentar aviamento.' });
    await tool(edu, 'guardar_aprendizado')!.run(1, { regra: 'Responder sempre curto, como no WhatsApp.', para: 'equipe' });
    expect((await priv.aprendizados('engenharia')).map((l) => l.para)).toEqual(['você', 'equipe']);
    expect((await priv.aprendizados('pcp')).map((l) => l.texto)).toEqual(['Responder sempre curto, como no WhatsApp.']);
  });

  it('remover pelo número da lista; funcionário não tem as ferramentas', async () => {
    const { priv, ctx, tool } = montar();
    const edu = ctx('engenharia', 'herberth');
    await tool(edu, 'guardar_aprendizado')!.run(1, { regra: 'Regra antiga que não vale mais.' });
    await tool(edu, 'guardar_aprendizado')!.run(1, { regra: 'Regra que continua valendo.' });
    const r = await tool(edu, 'remover_aprendizado')!.run(1, { numero: 1 });
    expect(r).toMatchObject({ ok: true, removido: 'Regra antiga que não vale mais.' });
    expect((await priv.aprendizados('engenharia')).map((l) => l.texto)).toEqual(['Regra que continua valendo.']);
    expect(tool(ctx('engenharia', 'israel.lucas', 'producao'), 'guardar_aprendizado')).toBeUndefined();
  });
});
