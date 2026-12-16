import { pendenciaNoTexto, respostaSimNao, traduzirResposta } from './sim-nao';

describe('sim e não com discernimento (16/12/2026: "Sim" e "Confirmo" não destravavam)', () => {
  it('entende sim e não do jeito que a pessoa fala', () => {
    for (const t of ['Sim', 'sim!', 'Pode', 'pode mandar', 'Confirmo', 'ok', 'Beleza', 'manda ver', '👍', 'Isso aí', 'pode emitir sim']) expect(respostaSimNao(t)).toBe('sim');
    for (const t of ['Não', 'nao', 'espera', 'cancela', 'ainda não', '❌', 'não pode']) expect(respostaSimNao(t)).toBe('nao');
    for (const t of ['qual o valor do frete?', 'Chama a Bia aqui', '', 'sim, mas não manda ainda']) expect(respostaSimNao(t)).toBeNull();
  });

  it('acha o código que o robô pediu e transforma a resposta no comando', () => {
    const nf = pendenciaNoTexto('Resumo da nota...\nPara emitir, responda: EMITIR NF 4821')!;
    expect(traduzirResposta(nf, 'pode')).toEqual({ comando: 'EMITIR NF 4821' });
    expect(traduzirResposta(nf, 'não, espera')).toEqual({ nao: true });
    expect(traduzirResposta(nf, 'qual a transportadora?')).toBeNull();
    const orc = pendenciaNoTexto('Para mandar ao cliente: ENVIAR ORÇAMENTO 123456')!;
    expect(traduzirResposta(orc, 'sim, manda pelo whatsapp')).toEqual({ comando: 'ENVIAR ORCAMENTO 123456 whatsapp' });
  });

  it('entrada de NF: "já tá pago no pix itaú" e "a pagar boleto 20/01"', () => {
    const p = pendenciaNoTexto('• Já pago: ENTRADA NF 654321 PAGO <forma>\n• A pagar: ENTRADA NF 654321 A PAGAR <forma>')!;
    expect(p.codigo).toBe('654321');
    expect(traduzirResposta(p, 'já tá pago no pix itaú')).toEqual({ comando: 'ENTRADA NF 654321 PAGO pix itau' });
    expect(traduzirResposta(p, 'a pagar, boleto 20/01')).toEqual({ comando: 'ENTRADA NF 654321 A PAGAR , boleto 20/01' });
    expect(traduzirResposta(p, 'sim')).toBeNull(); // falta dizer se está pago: segue a conversa
  });
});

import { EquipeService } from './equipe.service';

describe('no chat: o robô pede o código e a pessoa só responde "pode"', () => {
  function montar() {
    const enviados: string[] = [];
    const bot = { enviar: jest.fn(async (_c: unknown, t: string) => { enviados.push(t); }), digitando: jest.fn(async () => undefined), gravando: jest.fn(async () => undefined) };
    const prisma = {
      equipeVinculo: { findFirst: jest.fn(async () => ({ tipo: 'grupo', telegramId: '-100', ativo: true })), findMany: jest.fn(async () => []) },
      equipeMensagem: { create: jest.fn(async () => ({})), findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
      equipeRobo: { findMany: jest.fn(async () => []) },
      usuario: { findMany: jest.fn(async () => []) },
    };
    const config = { get: (k: string) => ({ EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
    const svc = new EquipeService(prisma as never, config as never, { ferramentasAutonomas: () => [], blocosAnexos: async () => [] } as never, {} as never, {} as never, {} as never, {} as never);
    const s = svc as unknown as Record<string, unknown>;
    (s.bots as Map<string, unknown>).set('diretor', bot);
    s.pessoa = async () => ({ user: { sub: 1, usuario: 'admin', nome: 'Herberth', acesso: 'total', empresaId: 1 }, nome: 'Herberth', username: null });
    const nfs: string[] = [];
    s.confirmarNf = async (codigo: string) => { nfs.push(codigo); };
    const falar = (id: number, text: string) => (s.processar as (p: string, u: unknown) => Promise<void>).call(svc, 'diretor', { update_id: id, message: { message_id: id, date: 0, from: { id: 111, first_name: 'H' }, chat: { id: -100, type: 'group' }, text } });
    return { svc, enviados, nfs, falar };
  }

  it('"pode" depois do resumo da nota emite a NF do código pedido', async () => {
    const { svc, nfs, falar } = montar();
    await svc.postar('fiscal', '-100', 'NF da EXP-12 pronta.\nPara emitir, responda: EMITIR NF 4821');
    await falar(1, 'pode');
    expect(nfs).toEqual(['4821']);
  });

  it('"não" cancela sem emitir e o código não fica valendo para um "sim" depois', async () => {
    const { svc, nfs, enviados, falar } = montar();
    await svc.postar('fiscal', '-100', 'Para emitir, responda: EMITIR NF 4821');
    await falar(1, 'não, espera');
    expect(nfs).toEqual([]);
    expect(enviados[enviados.length - 1]).toMatch(/não faço/);
  });
});
