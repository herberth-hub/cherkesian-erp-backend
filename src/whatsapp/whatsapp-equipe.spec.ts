import { WhatsappService } from './whatsapp.service';

/** Agente da equipe escreve no WhatsApp; a resposta volta para ele, não para o robô comercial. */
describe('whatsapp: conversa aberta pela equipe', () => {
  function montar(provedor: string) {
    const conversas: Array<Record<string, unknown>> = [];
    const msgs: Array<{ id: number; conversaId: number; origem: string; texto: string }> = [];
    const prisma = {
      whatsAppConfig: { findUnique: jest.fn(async () => ({ provedor, token: 'tk', phoneId: 'inst' })) },
      whatsAppConversa: {
        upsert: jest.fn(async ({ where, create, update }: { where: { empresaId_telefone: { telefone: string } }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
          let c = conversas.find((x) => x.telefone === where.empresaId_telefone.telefone);
          if (c) Object.assign(c, update); else { c = { id: conversas.length + 1, estado: 'bot', nome: null, ...create }; conversas.push(c); }
          return c;
        }),
        update: jest.fn(async () => ({})),
        findUnique: jest.fn(async () => ({ estado: 'equipe' })),
      },
      whatsAppMensagem: {
        create: jest.fn(async ({ data }: { data: { conversaId: number; origem: string; texto: string } }) => { msgs.push({ id: msgs.length + 1, ...data }); return {}; }),
        findFirst: jest.fn(async ({ where }: { where: { conversaId: number } }) => [...msgs].reverse().find((m) => m.conversaId === where.conversaId && m.origem === 'sistema' && m.texto.startsWith('equipe:')) ?? null),
      },
    };
    const config = { get: () => undefined };
    const svc = new WhatsappService(prisma as never, config as never);
    return { svc, conversas, msgs };
  }

  afterEach(() => jest.restoreAllMocks());

  it('envia, marca a conversa e devolve a resposta ao agente', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{"messageId":"x"}', { status: 200 }));
    const { svc, conversas } = montar('zapi');
    const r = await svc.enviarPelaEquipe(1, { telefone: '+55 11 94935‑6091', nome: 'Lene', texto: 'Olá, Lene!', persona: 'pcp', chatId: '-100', solicitanteId: 1 });
    expect(r).toMatchObject({ ok: true, telefone: '5511949356091' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/send-text');
    expect(conversas[0].estado).toBe('equipe');

    const ouvidas: unknown[] = [];
    svc.ouvinteEquipe = async (ev) => { ouvidas.push(ev); };
    const pensar = jest.spyOn(svc as never, 'pensar' as never);
    const res = await svc.receberMensagem(1, '5511949356091', 'Oi! Fazemos 300 jalecos por semana.');
    expect(res.estado).toBe('equipe');
    expect(pensar).not.toHaveBeenCalled(); // robô comercial fica de fora
    expect(ouvidas).toEqual([{ persona: 'pcp', chatId: '-100', solicitanteId: 1, telefone: '5511949356091', nome: 'Lene', texto: 'Oi! Fazemos 300 jalecos por semana.' }]);
  });

  it('sem número conectado: não finge que mandou', async () => {
    const { svc, conversas } = montar('simulado');
    const r = await svc.enviarPelaEquipe(1, { telefone: '11949356091', texto: 'Olá', persona: 'pcp', chatId: '-100', solicitanteId: 1 });
    expect(r.ok).toBe(false);
    expect(r.erro).toContain('não está conectado');
    expect(conversas).toHaveLength(0);
  });

  it('provedor recusou: devolve o erro', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{"error":"not connected"}', { status: 400 }));
    const { svc } = montar('zapi');
    const r = await svc.enviarPelaEquipe(1, { telefone: '11949356091', texto: 'Olá', persona: 'pcp', chatId: '-100', solicitanteId: 1 });
    expect(r.ok).toBe(false);
    expect(r.erro).toContain('HTTP 400');
  });
});
