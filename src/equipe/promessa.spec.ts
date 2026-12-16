import { EquipeService } from './equipe.service';
import { COBRANCA_INTERNA, prometeuSemFazer } from './promessa';

/** "Não espere eu cobrar pra dar a resposta" (Herberth, 15/12/2026). Banco e IA FALSOS. */
describe('agente que promete e para', () => {
  it('reconhece promessa sem ação', () => {
    for (const t of ['Vou gerar de novo agora, corrigindo esses dois pontos.', 'Já te mando o mockup!', 'Aguarde um momento.', 'Gerando agora 🎨', 'Em instantes fica pronto.'])
      expect(prometeuSemFazer(t)).toBe(true);
    for (const t of ['Pronto, mandei os 3 mockups.', 'Já chamo o pessoal.', 'Falta o PDF do book: ele não está guardado no chat.'])
      expect(prometeuSemFazer(t)).toBe(false);
  });

  function montar(respostas: Array<Record<string, unknown>>) {
    const config = { get: (k: string) => ({ ANTHROPIC_API_KEY: 'x', EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
    const prisma = { equipeMensagem: { create: jest.fn(async () => ({})), findMany: jest.fn(async () => []), count: jest.fn(async () => 0) }, equipeVinculo: { findMany: jest.fn(async () => []) }, usuario: { findMany: jest.fn(async () => []) } };
    const svc = new EquipeService(prisma as never, config as never, { ferramentasAutonomas: () => [], blocosAnexos: async () => [] } as never, {} as never, {} as never, {} as never, {} as never);
    const pedidos: Array<{ messages: Array<{ content: unknown }> }> = [];
    (svc as unknown as Record<string, unknown>).client = { messages: { create: jest.fn(async (req: { messages: Array<{ content: unknown }> }) => { pedidos.push(JSON.parse(JSON.stringify(req))); return respostas.shift(); }) } };
    const ctx = { persona: 'engenharia', user: { sub: 1, usuario: 'herberth', nome: 'Herberth', acesso: 'total', empresaId: 1 }, chatId: '-5', grupo: true, registro: [] as string[] };
    return { svc, pedidos, ctx };
  }
  const fala = (text: string) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text }] });

  it('"vou gerar agora" volta UMA vez para o agente fazer, sem o dono cobrar', async () => {
    const { svc, pedidos, ctx } = montar([fala('Vou gerar de novo agora, corrigindo.'), fala('Pronto: mockup gerado e enviado.')]);
    const r = await svc.rodarAgente(ctx as never, 'refaz o mockup');
    expect(r).toBe('Pronto: mockup gerado e enviado.');
    expect(pedidos).toHaveLength(2);
    expect(JSON.stringify(pedidos[1].messages[pedidos[1].messages.length - 1].content)).toContain(COBRANCA_INTERNA.slice(0, 40));
  });

  it('cobra só uma vez (não entra em loop) e resposta normal não é cobrada', async () => {
    const a = montar([fala('Vou verificar.'), fala('Vou verificar sim.')]);
    expect(await a.svc.rodarAgente(a.ctx as never, 'x')).toBe('Vou verificar sim.');
    expect(a.pedidos).toHaveLength(2);
    const b = montar([fala('Feito: OP-0257 está no Acabamento.')]);
    await b.svc.rodarAgente(b.ctx as never, 'x');
    expect(b.pedidos).toHaveLength(1);
  });
});
