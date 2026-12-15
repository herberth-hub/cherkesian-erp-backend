import { EquipeService, anunciaArquivos } from './equipe.service';

/**
 * 15/12/2026: Herberth chamou o Eduardo, escreveu "Segue as fotos dos modelos" e as
 * 10 fotos chegaram 10 s depois. O Ricardo respondeu ao texto sozinho ("não consigo
 * visualizar fotos") e depois analisou as fotos no lugar do Eduardo.
 */
describe('equipe: "segue as fotos" espera as fotos e fica com quem foi chamado', () => {
  const GRUPO = -100;
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function montar() {
    const enviados: string[] = [];
    const bot = { enviar: jest.fn(async (_c: unknown, t: string) => { enviados.push(t); }), digitando: jest.fn(async () => undefined), gravando: jest.fn(async () => undefined), baixar: jest.fn(async (id: string) => ({ base64: 'IMG-' + id, caminho: 'photos/x.jpg' })) };
    const prisma = {
      equipeVinculo: { findFirst: jest.fn(async () => ({ tipo: 'grupo', telegramId: String(GRUPO), ativo: true })), findMany: jest.fn(async () => []) },
      equipeMensagem: { create: jest.fn(async () => ({})), findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
      equipeRobo: { findMany: jest.fn(async () => []) },
      usuario: { findMany: jest.fn(async () => []) },
    };
    const config = { get: (k: string) => ({ ANTHROPIC_API_KEY: 'x', EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
    const blocos: unknown[][] = [];
    const agente = { ferramentasAutonomas: () => [], blocosAnexos: async (a: unknown[]) => { blocos.push(a); return []; } };
    const svc = new EquipeService(prisma as never, config as never, agente as never, {} as never, {} as never, {} as never, {} as never);
    const s = svc as unknown as Record<string, unknown>;
    for (const p of ['diretor', 'engenharia']) (s.bots as Map<string, unknown>).set(p, bot);
    Object.assign(s.usernames as Record<string, string>, { diretor: 'cherkesian_ricardo_bot', engenharia: 'cherkesian_eduardo_bot' });
    const quem: string[] = [];
    const responder = s.responder as (...a: unknown[]) => Promise<void>;
    s.responder = async (...a: unknown[]) => { quem.push(a[0] as string); return responder.apply(svc, a); };
    s.client = { messages: { create: jest.fn(async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] })) } };
    s.pessoa = async () => ({ user: { sub: 1, usuario: 'admin', nome: 'Herberth Cherkesian', acesso: 'total', empresaId: 1 }, nome: 'Herberth Cherkesian', username: null });
    let id = 10;
    const manda = (m: Record<string, unknown>) => svc.receber('diretor', {
      update_id: id, message: { message_id: id++, from: { id: 111, first_name: 'Herberth' }, chat: { id: GRUPO, type: 'group' }, ...m },
    } as never);
    const esvazia = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
    return { manda, quem, blocos, enviados, esvazia };
  }

  it('reconhece o anúncio de fotos', () => {
    expect(anunciaArquivos('Segue as fotos dos modelos')).toBe(true);
    expect(anunciaArquivos('mandando os prints agora')).toBe(true);
    expect(anunciaArquivos('já te mando o book')).toBe(true);
    expect(anunciaArquivos('segue o baile')).toBe(false);
    expect(anunciaArquivos('as fotos ficaram ótimas')).toBe(false);
  });

  it('texto + 10 fotos 10 s depois = UMA resposta do Eduardo com as 10 fotos', async () => {
    const t = montar();
    t.manda({ text: 'Eduardo, vou enviar as fotos dos modelos' });
    await jest.advanceTimersByTimeAsync(10);
    await t.esvazia();
    expect(t.quem).toEqual(['engenharia']);

    t.manda({ text: 'Segue as fotos dos modelos' });
    await jest.advanceTimersByTimeAsync(10_000);
    await t.esvazia();
    expect(t.quem).toEqual(['engenharia']); // ninguém respondeu ao texto sozinho

    for (let i = 1; i <= 10; i++) t.manda({ photo: [{ file_id: `p${i}`, width: 1 }, { file_id: `G${i}`, width: 9 }], media_group_id: 'alb' });
    await jest.advanceTimersByTimeAsync(EquipeService.ESPERA_LOTE_MS + 100);
    await t.esvazia();
    expect(t.quem).toEqual(['engenharia', 'engenharia']);
    const fotos = JSON.stringify(t.blocos.at(-1));
    for (let i = 1; i <= 10; i++) expect(fotos).toContain(`IMG-G${i}`);
  });

  it('anúncio sem foto em 45 s: segue só o texto (não fica preso)', async () => {
    const t = montar();
    t.manda({ text: 'segue as fotos' });
    await jest.advanceTimersByTimeAsync(EquipeService.ESPERA_ANUNCIO_MS + 100);
    await t.esvazia();
    expect(t.quem).toEqual(['diretor']);
  });
});
