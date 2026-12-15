import { EquipeService } from './equipe.service';

/**
 * Aviso externo (POST /equipe/aviso): o Claude Code no PC do Herberth parou
 * esperando aprovação → o Ricardo manda no privado de quem está logado.
 */
describe('equipe: aviso externo no privado', () => {
  const vinculos = [{ tipo: 'usuario', telegramId: '111', usuarioId: 1, ativo: true }];
  const ADMIN = { sub: 1, usuario: 'admin', nome: 'Herberth Cherkesian', acesso: 'total', empresaId: 1 };

  function montar(comRobo = true) {
    const enviados: Array<{ chat: string; texto: string }> = [];
    const bot = { enviar: jest.fn(async (chat: string | number, texto: string) => { enviados.push({ chat: String(chat), texto }); }) };
    const prisma = {
      equipeVinculo: {
        findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
          vinculos.find((v) => v.tipo === where.tipo && v.usuarioId === where.usuarioId) ?? null),
      },
      equipeMensagem: { create: jest.fn(async () => ({})) },
    };
    const config = { get: (k: string) => ({ EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
    const svc = new EquipeService(prisma as never, config as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    if (comRobo) ((svc as unknown as Record<string, unknown>).bots as Map<string, unknown>).set('diretor', bot);
    return { svc, enviados, prisma };
  }

  it('manda no privado do vinculado e guarda no histórico', async () => {
    const { svc, enviados, prisma } = montar();
    const r = await svc.avisarPrivado(ADMIN as never, 'O Claude parou: precisa da sua aprovação.');
    expect(r).toEqual({ ok: true });
    expect(enviados).toEqual([{ chat: '111', texto: 'O Claude parou: precisa da sua aprovação.' }]);
    expect(prisma.equipeMensagem.create).toHaveBeenCalledTimes(1);
  });

  it('o mesmo texto em menos de 1 minuto não sai de novo', async () => {
    const { svc, enviados } = montar();
    await svc.avisarPrivado(ADMIN as never, 'igual');
    const r = await svc.avisarPrivado(ADMIN as never, 'igual');
    expect(r).toEqual({ ok: true, repetido: true });
    expect(enviados).toHaveLength(1);
  });

  it('sem vínculo, sem robô ou texto vazio: não envia e explica', async () => {
    const a = montar();
    expect((await a.svc.avisarPrivado({ ...ADMIN, sub: 7 } as never, 'oi')).ok).toBe(false);
    expect((await a.svc.avisarPrivado(ADMIN as never, '   ')).ok).toBe(false);
    const b = montar(false);
    expect((await b.svc.avisarPrivado(ADMIN as never, 'oi')).ok).toBe(false);
    expect(a.enviados).toHaveLength(0);
    expect(b.enviados).toHaveLength(0);
  });
});
