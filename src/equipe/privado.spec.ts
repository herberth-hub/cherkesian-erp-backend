import { EquipeService } from './equipe.service';

/**
 * Grupo × privado: pedido sensível feito no grupo é respondido no PRIVADO de
 * quem pediu; e, sem chamar ninguém pelo nome, o Ricardo só responde ao dono.
 */
describe('equipe: privado e dono', () => {
  const GRUPO = -100;
  const ADMIN = { id: 1, usuario: 'admin', nome: 'Herberth Cherkesian', acesso: 'total' };
  const ISRAEL = { id: 9, usuario: 'ISRAEL.LUCAS', nome: 'Israel Lucas', acesso: 'total' };
  const vinculos = [
    { tipo: 'usuario', telegramId: '111', usuarioId: 1, ativo: true },
    { tipo: 'usuario', telegramId: '999', usuarioId: 9, ativo: true },
    { tipo: 'grupo', telegramId: String(GRUPO), ativo: true },
  ];

  function montar(respostasIA: Array<Record<string, unknown>>, privadoFalha = false) {
    const enviados: Array<{ chat: string; texto: string }> = [];
    const bot = {
      enviar: jest.fn(async (chat: string | number, texto: string) => { enviados.push({ chat: String(chat), texto }); }),
      digitando: jest.fn(async (chat: string | number) => {
        if (privadoFalha && Number(chat) > 0) throw new Error("Telegram sendChatAction: Forbidden: bot can't initiate conversation with a user");
      }),
      gravando: jest.fn(async () => undefined),
    };
    const prisma = {
      equipeVinculo: {
        findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
          vinculos.find((v) => v.tipo === where.tipo && (where.telegramId === undefined || v.telegramId === where.telegramId) && (where.usuarioId === undefined || v.usuarioId === where.usuarioId)) ?? null),
        findMany: jest.fn(async () => vinculos.filter((v) => v.tipo === 'usuario')),
      },
      usuario: {
        findUnique: jest.fn(async ({ where }: { where: { id: number } }) => [ADMIN, ISRAEL].find((u) => u.id === where.id) ?? null),
        findFirst: jest.fn(async ({ where }: { where: { id: number } }) => [ADMIN, ISRAEL].find((u) => u.id === where.id) ?? null),
        findMany: jest.fn(async () => [ADMIN, ISRAEL]),
      },
      equipeMensagem: { create: jest.fn(async () => ({})), findMany: jest.fn(async () => []) },
      equipeRobo: { findMany: jest.fn(async () => []) },
    };
    const config = { get: (k: string) => ({ ANTHROPIC_API_KEY: 'x', EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
    const agente = { ferramentasAutonomas: () => [], blocosAnexos: async () => [] };
    const svc = new EquipeService(prisma as never, config as never, agente as never, {} as never, {} as never, {} as never, {} as never);
    const s = svc as unknown as Record<string, unknown>;
    (s.bots as Map<string, unknown>).set('diretor', bot);
    (s.usernames as Record<string, string>).diretor = 'cherkesian_ricardo_bot';
    const chamadasIA: Array<{ system: unknown }> = [];
    s.client = { messages: { create: jest.fn(async (req: { system: unknown }) => { chamadasIA.push(req); return respostasIA.shift() ?? { stop_reason: 'end_turn', content: [{ type: 'text', text: '?' }] }; }) } };
    // pessoa(): vínculo → usuário do ERP
    s.pessoa = async (tid: string) => {
      const v = vinculos.find((x) => x.tipo === 'usuario' && x.telegramId === tid);
      const u = v && [ADMIN, ISRAEL].find((x) => x.id === v.usuarioId);
      return u ? { user: { sub: u.id, usuario: u.usuario, nome: u.nome, acesso: u.acesso, empresaId: 1 }, nome: u.nome, username: null } : null;
    };
    const processar = (de: number, texto: string) => (s.processar as (p: string, u: unknown) => Promise<void>).call(svc, 'diretor', {
      update_id: 1, message: { message_id: 5, from: { id: de, first_name: 'X' }, chat: { id: GRUPO, type: 'group' }, text: texto },
    });
    return { processar, enviados, chamadasIA };
  }
  const espera = () => new Promise((r) => setTimeout(r, 450));

  it('pedido de valores no grupo: responde no privado de quem pediu e no grupo só avisa', async () => {
    const { processar, enviados } = montar([
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'responder_no_privado', input: { pedido: 'quanto tenho a receber esta semana' } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Mandei no seu privado.' }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Esta semana: R$ 10.000 a receber.' }] },
    ]);
    await processar(111, 'Ricardo, quanto tenho a receber esta semana?');
    await espera();
    expect(enviados).toEqual([
      { chat: String(GRUPO), texto: 'Mandei no seu privado.' },
      { chat: '111', texto: 'Esta semana: R$ 10.000 a receber.' },
    ]);
  });

  it('se a pessoa nunca abriu o privado do robô, avisa no grupo como fazer (sem gastar IA)', async () => {
    const { processar, enviados, chamadasIA } = montar([
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'responder_no_privado', input: { pedido: 'comissões do mês' } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Mandei no seu privado.' }] },
    ], true);
    await processar(111, 'Ricardo, minhas comissões do mês?');
    await espera();
    expect(chamadasIA).toHaveLength(2);
    expect(enviados[1].chat).toBe(String(GRUPO));
    expect(enviados[1].texto).toContain('@cherkesian_ricardo_bot');
    expect(enviados[1].texto).toContain('Iniciar');
  });

  it('sem chamar nome: responde ao dono (admin), mas não a outro usuário com acesso total', async () => {
    const a = montar([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Bom dia!' }] }]);
    await a.processar(999, 'Show, grato');
    expect(a.enviados).toHaveLength(0);
    await a.processar(111, 'Bom dia');
    expect(a.enviados).toEqual([{ chat: String(GRUPO), texto: 'Bom dia!' }]);
  });
});
