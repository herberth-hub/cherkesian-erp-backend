import { EquipeService } from './equipe.service';
import { filtroOpPorBusca, resumoOp } from '../agente/agente.service';

/**
 * Israel mandou a foto da OP e só DEPOIS marcou a Paty: a foto ficava para trás
 * e ela pedia o número que estava na imagem.
 */
describe('equipe: foto mandada antes de chamar o agente', () => {
  const GRUPO = -100;
  function montar() {
    const enviados: string[] = [];
    const bot = { enviar: jest.fn(async (_c: unknown, t: string) => { enviados.push(t); }), digitando: jest.fn(async () => undefined), gravando: jest.fn(async () => undefined), baixar: jest.fn(async (id: string) => ({ base64: 'IMG-' + id, caminho: 'photos/x.jpg' })) };
    const prisma = {
      equipeVinculo: { findFirst: jest.fn(async () => ({ tipo: 'grupo', telegramId: String(GRUPO), ativo: true })), findMany: jest.fn(async () => []) },
      equipeMensagem: { create: jest.fn(async () => ({})), findMany: jest.fn(async () => []) },
      equipeRobo: { findMany: jest.fn(async () => []) },
      usuario: { findMany: jest.fn(async () => []) },
    };
    const config = { get: (k: string) => ({ ANTHROPIC_API_KEY: 'x', EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
    const blocos: unknown[] = [];
    const agente = { ferramentasAutonomas: () => [], blocosAnexos: async (a: unknown[]) => { blocos.push(a); return []; } };
    const svc = new EquipeService(prisma as never, config as never, agente as never, {} as never, {} as never, {} as never, {} as never);
    const s = svc as unknown as Record<string, unknown>;
    for (const p of ['diretor', 'pcp']) (s.bots as Map<string, unknown>).set(p, bot);
    Object.assign(s.usernames as Record<string, string>, { diretor: 'cherkesian_ricardo_bot', pcp: 'cherkesian_paty_bot' });
    const entradas: string[] = [];
    s.client = { messages: { create: jest.fn(async (req: { messages: Array<{ content: unknown }> }) => {
      entradas.push(JSON.stringify(req.messages[0].content));
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] };
    }) } };
    s.pessoa = async () => ({ user: { sub: 9, usuario: 'israel', nome: 'ISRAEL LUCAS', acesso: 'producao', empresaId: 1 }, nome: 'ISRAEL LUCAS', username: null });
    let id = 10;
    const manda = (m: Record<string, unknown>) => (s.processar as (p: string, u: unknown) => Promise<void>).call(svc, 'diretor', {
      update_id: id, message: { message_id: id++, from: { id: 222, first_name: 'Israel' }, chat: { id: GRUPO, type: 'group' }, ...m },
    });
    return { manda, enviados, entradas, blocos, prisma };
  }

  it('foto sem chamar ninguém fica guardada e vai junto quando ele marca a Paty', async () => {
    const t = montar();
    await t.manda({ photo: [{ file_id: 'p', width: 1 }, { file_id: 'GRANDE', width: 9 }] });
    expect(t.enviados).toEqual([]);
    expect(JSON.stringify(t.prisma.equipeMensagem.create.mock.calls)).toContain('📎');
    await t.manda({ text: '@cherkesian_paty_bot olha a op' });
    expect(t.blocos).toHaveLength(1);
    expect(JSON.stringify(t.blocos[0])).toContain('IMG-GRANDE');
    expect(t.entradas[0]).toContain('mandou logo antes');
    // usada uma vez: a próxima pergunta não leva a foto de novo
    await t.manda({ text: '@cherkesian_paty_bot e agora?' });
    expect(JSON.stringify(t.blocos[1] ?? [])).not.toContain('IMG-GRANDE');
  });

  it('responder em cima da foto leva a foto', async () => {
    const t = montar();
    await t.manda({ text: '@cherkesian_paty_bot essa aqui', reply_to_message: { message_id: 1, from: { id: 333, first_name: 'X' }, chat: { id: GRUPO, type: 'group' }, photo: [{ file_id: 'CITADA', width: 5 }] } });
    expect(JSON.stringify(t.blocos[0])).toContain('IMG-CITADA');
  });
});

describe('agente: consultar_producao acha OP antiga', () => {
  it('busca por OP, por pedido e número puro', () => {
    expect(filtroOpPorBusca('OP-0226')).toEqual({ numero: { in: ['OP-0226'] } });
    expect(filtroOpPorBusca('op 226')).toEqual({ numero: { in: ['OP-0226', 'OP-226'] } });
    expect(filtroOpPorBusca('PV169')).toEqual({ pedido: { numero: { equals: 'PV169', mode: 'insensitive' } } });
    expect(JSON.stringify(filtroOpPorBusca('226'))).toContain('PV226');
  });
  it('faltam por tamanho = grade (ou cortado) − etiquetado', () => {
    const r = resumoOp({ numero: 'OP-0226', quantidade: 1180, status: 'a_iniciar', progresso: 0, prioridade: 'media', setorAtual: null, entregaPrev: null, cor: 'BRANCO', gradeTamanhos: { G: 249, M: 381, P: 283, GG: 102, PP: 165 }, gradeCortada: null, quantidadeCortada: null, gradeConcluida: { G: 160 }, quantidadeConcluida: 160, gradeFases: null, pedido: { numero: 'PV169', cliente: { nome: 'INTS', fantasia: 'INTS HDSA' } } });
    expect(r.faltam).toBe(1020);
    expect(r.faltam_por_tamanho).toEqual({ G: 89, M: 381, P: 283, GG: 102, PP: 165 });
    expect(r.pedido).toBe('PV169');
  });
});
