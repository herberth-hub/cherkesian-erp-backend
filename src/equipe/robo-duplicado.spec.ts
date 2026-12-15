import { EquipeService } from './equipe.service';
import { TelegramBot } from './telegram';
import { cifrar } from './cofre';

/** O token da Júlia colado na Bia: a tela recusa, e o que já estava salvo se conserta no boot. */
describe('equipe: um robô por agente', () => {
  beforeAll(() => { process.env.EQUIPE_COFRE_CHAVE = 'teste-cofre-123456789012345678901234'; });
  afterEach(() => jest.restoreAllMocks());

  function montar(salvos: Array<{ id: number; persona: string; username: string }>) {
    const apagados: number[] = [];
    const prisma = {
      equipeRobo: {
        findMany: jest.fn(async () => salvos.map((r) => ({ ...r, empresaId: 1, tokenCifrado: cifrar('123456789:AAA' + r.username) }))),
        delete: jest.fn(async ({ where }: { where: { id: number } }) => { apagados.push(where.id); return {}; }),
        upsert: jest.fn(),
      },
    };
    const config = { get: (k: string) => ({ RENDER_EXTERNAL_URL: 'https://erp.exemplo', EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
    const svc = new EquipeService(prisma as never, config as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    return { svc, apagados, prisma };
  }

  it('boot: o duplicado sai e o webhook volta para o dono', async () => {
    const hooks: string[] = [];
    jest.spyOn(TelegramBot.prototype, 'configurarWebhook').mockImplementation(async (url: string) => { hooks.push(url); return {} as never; });
    const { svc, apagados } = montar([
      { id: 5, persona: 'atendente', username: 'cherkesian_julia_bot' },
      { id: 8, persona: 'fiscal', username: 'cherkesian_julia_bot' },
    ]);
    await (svc as unknown as { carregarRobosSalvos: () => Promise<void> }).carregarRobosSalvos();
    const s = svc as unknown as { bots: Map<string, unknown> };
    expect(apagados).toEqual([8]);
    expect(s.bots.has('atendente')).toBe(true);
    expect(s.bots.has('fiscal')).toBe(false);
    expect(hooks).toEqual(['https://erp.exemplo/api/v1/equipe/telegram/atendente']);
  });

  it('tela: recusa token que já é de outro agente', async () => {
    jest.spyOn(TelegramBot.prototype, 'eu').mockResolvedValue({ username: 'cherkesian_julia_bot' } as never);
    const { svc, prisma } = montar([]);
    (svc as unknown as { usernames: Record<string, string> }).usernames.atendente = 'cherkesian_julia_bot';
    await expect(svc.salvarRobo({ usuario: 'admin' } as never, 'fiscal', '123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKKlll'))
      .rejects.toThrow('já é o robô do(a) Júlia');
    expect(prisma.equipeRobo.upsert).not.toHaveBeenCalled();
  });
});
