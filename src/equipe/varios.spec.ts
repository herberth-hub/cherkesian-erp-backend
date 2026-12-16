import { EquipeService } from './equipe.service';
import { chamouTodos, personasChamadas } from './personas';
import { comRede } from './telegram';

/** Vários agentes chamados na mesma mensagem respondem em sequência; rede instável não cala ninguém. */
describe('equipe: vários chamados + rede', () => {
  const U = { diretor: 'cherkesian_ricardo_bot', pcp: 'cherkesian_paty_bot', engenharia: 'cherkesian_eduardo_bot', atendente: 'cherkesian_julia_bot' };

  it('acha todos os chamados, na ordem da mensagem', () => {
    expect(personasChamadas('@cherkesian_paty_bot @cherkesian_eduardo_bot @cherkesian_julia_bot cadê o áudio?', U)).toEqual(['pcp', 'engenharia', 'atendente']);
    expect(personasChamadas('Júlia e Ricardo, vejam isso', U)).toEqual(['atendente', 'diretor']);
    expect(personasChamadas('show, grato', U)).toEqual([]);
    expect(chamouTodos('Bom dia, pessoal! Cada um manda um áudio')).toBe(true);
    expect(chamouTodos('Todo mundo aí?')).toBe(true);
    expect(chamouTodos('a gente segue')).toBe(false);
  });

  it('rede caiu: tenta de novo; erro do Telegram não repete', async () => {
    let n = 0;
    await expect(comRede(async () => { if (++n < 3) throw new TypeError('fetch failed'); return 'ok'; }, [1, 1])).resolves.toBe('ok');
    expect(n).toBe(3);
    let m = 0;
    await expect(comRede(async () => { m++; throw new Error('Telegram sendMessage: Bad Request'); }, [1, 1])).rejects.toThrow('Bad Request');
    expect(m).toBe(1);
  });

  function montar(textos: string[], falhaEm?: string) {
    const GRUPO = -100;
    const enviados: Array<{ robo: string; texto: string }> = [];
    const bots = new Map<string, unknown>();
    for (const p of ['diretor', 'pcp', 'engenharia', 'atendente']) {
      bots.set(p, {
        enviar: jest.fn(async (_c: unknown, texto: string) => {
          if (p === falhaEm && !texto.includes('problema')) throw new Error('fetch failed');
          enviados.push({ robo: p, texto });
        }),
        digitando: jest.fn(async () => undefined), gravando: jest.fn(async () => undefined),
      });
    }
    const prisma = {
      equipeVinculo: { findFirst: jest.fn(async () => ({ tipo: 'grupo', telegramId: String(GRUPO), ativo: true })), findMany: jest.fn(async () => []) },
      equipeMensagem: { create: jest.fn(async () => ({})), findMany: jest.fn(async () => []) },
      equipeRobo: { findMany: jest.fn(async () => []) },
      usuario: { findMany: jest.fn(async () => []) },
    };
    const config = { get: (k: string) => ({ ANTHROPIC_API_KEY: 'x', EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
    const svc = new EquipeService(prisma as never, config as never, { ferramentasAutonomas: () => [], blocosAnexos: async () => [] } as never, {} as never, {} as never, {} as never, {} as never);
    const s = svc as unknown as Record<string, unknown>;
    for (const [k, v] of bots) (s.bots as Map<string, unknown>).set(k, v);
    Object.assign(s.usernames as Record<string, string>, U);
    const entradas: string[] = [];
    s.client = { messages: { create: jest.fn(async (req: { messages: Array<{ content: unknown }> }) => {
      entradas.push(JSON.stringify(req.messages[0].content));
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: textos.shift() ?? '?' }] };
    }) } };
    s.pessoa = async () => ({ user: { sub: 1, usuario: 'admin', nome: 'Herberth Cherkesian', acesso: 'total', empresaId: 1 }, nome: 'Herberth Cherkesian', username: null });
    const processar = (texto: string) => (s.processar as (p: string, u: unknown) => Promise<void>).call(svc, 'diretor', {
      update_id: 1, message: { message_id: 7, from: { id: 111, first_name: 'H' }, chat: { id: GRUPO, type: 'group' }, text: texto },
    });
    return { processar, enviados, entradas };
  }

  it('@paty @eduardo @julia: os três respondem, cada um pelo seu robô, em ordem', async () => {
    const t = montar(['Sou a Paty.', 'Sou o Eduardo.', 'Sou a Júlia.']);
    await t.processar('@cherkesian_paty_bot @cherkesian_eduardo_bot @cherkesian_julia_bot cadê o áudio de vocês?');
    expect(t.enviados.map((e) => e.robo)).toEqual(['pcp', 'engenharia', 'atendente']);
    expect(t.entradas[1]).toContain('2º de 3');
  });

  it('"pessoal" do dono chama a equipe toda; se um falhar, avisa e os outros seguem', async () => {
    const t = montar(['R', 'P', 'E', 'J'], 'pcp');
    await t.processar('Bom dia, pessoal. Cada um manda um áudio se apresentando.');
    // Bia (fiscal), Helena (qualidade) e Marina (ecommerce) sem robô próprio no teste falam pelo robô do Ricardo.
    expect(t.enviados.map((e) => e.robo)).toEqual(['diretor', 'pcp', 'engenharia', 'atendente', 'diretor', 'diretor', 'diretor']);
    expect(t.enviados[1].texto).toContain('problema de conexão');
  });
});

describe('equipe: Ricardo passa a palavra', () => {
  it('passar_a_palavra faz Paty, Eduardo e Júlia falarem depois dele, em áudio', async () => {
    const enviados: Array<{ robo: string; texto: string; voz?: boolean }> = [];
    const bots = new Map<string, unknown>();
    for (const p of ['diretor', 'pcp', 'engenharia', 'atendente']) {
      bots.set(p, {
        enviar: jest.fn(async (_c: unknown, texto: string) => { enviados.push({ robo: p, texto }); }),
        enviarVoz: jest.fn(async (_c: unknown, _a: unknown, legenda: string) => { enviados.push({ robo: p, texto: legenda, voz: true }); }),
        digitando: jest.fn(async () => undefined), gravando: jest.fn(async () => undefined),
      });
    }
    const prisma = {
      equipeVinculo: { findFirst: jest.fn(async () => ({ tipo: 'grupo', telegramId: '-100', ativo: true })), findMany: jest.fn(async () => []) },
      equipeMensagem: { create: jest.fn(async () => ({})), findMany: jest.fn(async () => []) },
      equipeRobo: { findMany: jest.fn(async () => []) },
      usuario: { findMany: jest.fn(async () => []) },
    };
    const config = { get: (k: string) => ({ ANTHROPIC_API_KEY: 'x', EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
    const svc = new EquipeService(prisma as never, config as never, { ferramentasAutonomas: () => [], blocosAnexos: async () => [] } as never, {} as never, {} as never, {} as never, {} as never);
    const s = svc as unknown as Record<string, unknown>;
    for (const [k, v] of bots) (s.bots as Map<string, unknown>).set(k, v);
    (s.voz as Record<string, unknown>) = { podeOuvir: true, podeFalar: true, falar: async () => Buffer.from('x') };
    const respostas: Array<Record<string, unknown>> = [
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'passar_a_palavra', input: { agentes: ['pcp', 'engenharia', 'atendente'], pedido: 'se apresentar', em_audio: true } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Já chamo o pessoal.' }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sou a Paty.' }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sou o Eduardo.' }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sou a Júlia.' }] },
    ];
    s.client = { messages: { create: jest.fn(async () => respostas.shift()) } };
    s.pessoa = async () => ({ user: { sub: 1, usuario: 'admin', nome: 'Herberth Cherkesian', acesso: 'total', empresaId: 1 }, nome: 'Herberth Cherkesian', username: null });
    await (s.processar as (p: string, u: unknown) => Promise<void>).call(svc, 'diretor', {
      update_id: 1, message: { message_id: 9, from: { id: 111, first_name: 'H' }, chat: { id: -100, type: 'group' }, text: 'Cadê' },
    });
    await new Promise((r) => setTimeout(r, 1900));
    expect(enviados.map((e) => e.robo)).toEqual(['diretor', 'pcp', 'engenharia', 'atendente']);
    expect(enviados.slice(1).every((e) => e.voz)).toBe(true);
  });
});

describe('equipe: várias fotos = uma resposta', () => {
  it('4 fotos seguidas + texto: o agente responde uma vez, com as 4 fotos', async () => {
    EquipeService.ESPERA_LOTE_MS = 60;
    const enviados: string[] = [];
    const bot = {
      enviar: jest.fn(async (_c: unknown, t: string) => { enviados.push(t); }),
      digitando: jest.fn(async () => undefined), gravando: jest.fn(async () => undefined),
      baixar: jest.fn(async (id: string) => ({ base64: Buffer.from(id).toString('base64'), caminho: 'photos/' + id + '.jpg' })),
    };
    const prisma = {
      equipeVinculo: { findFirst: jest.fn(async () => ({ tipo: 'grupo', telegramId: '-100', ativo: true })), findMany: jest.fn(async () => []) },
      equipeMensagem: { create: jest.fn(async () => ({})), findMany: jest.fn(async () => []) },
      equipeRobo: { findMany: jest.fn(async () => []) },
      usuario: { findMany: jest.fn(async () => []) },
    };
    const config = { get: (k: string) => ({ ANTHROPIC_API_KEY: 'x', EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
    let blocosRecebidos = 0;
    const agente = { ferramentasAutonomas: () => [], blocosAnexos: async (a: unknown[]) => { blocosRecebidos = a.length; return a.map(() => ({ type: 'text', text: 'img' })); } };
    const svc = new EquipeService(prisma as never, config as never, agente as never, {} as never, {} as never, {} as never, {} as never);
    const s = svc as unknown as Record<string, unknown>;
    (s.bots as Map<string, unknown>).set('diretor', bot);
    const pedidos: string[] = [];
    s.client = { messages: { create: jest.fn(async (req: { messages: Array<{ content: unknown }> }) => {
      pedidos.push(JSON.stringify(req.messages[0].content));
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Analisei as 4 fotos.' }] };
    }) } };
    s.pessoa = async () => ({ user: { sub: 1, usuario: 'admin', nome: 'Herberth Cherkesian', acesso: 'total', empresaId: 1 }, nome: 'Herberth Cherkesian', username: null });
    const foto = (n: number) => ({ update_id: n, message: { message_id: n, date: 0, media_group_id: 'g1', from: { id: 111, first_name: 'H' }, chat: { id: -100, type: 'group' }, photo: [{ file_id: 'f' + n }] } });
    for (let n = 1; n <= 4; n++) svc.receber('diretor', foto(n) as never);
    svc.receber('diretor', { update_id: 9, message: { message_id: 9, date: 0, from: { id: 111, first_name: 'H' }, chat: { id: -100, type: 'group' }, text: 'Ricardo, o que acha dessa polo?' } } as never);
    await new Promise((r) => setTimeout(r, 300));
    expect(enviados).toEqual(['Analisei as 4 fotos.']);
    expect(blocosRecebidos).toBe(4);
    expect(pedidos[0]).toContain('o que acha dessa polo');
    expect(pedidos[0]).toContain('4 fotos');
  });
});
