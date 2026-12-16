import { EquipeService } from './equipe.service';
import { pediuDeNovo } from './promessa';

/**
 * "Mandei uma foto, ele gerou o mockup, dei o feedback e ele pede a foto de novo"
 * (Herberth, 15/12/2026). O mockup em andamento guarda as referências e cada
 * correção: o ajuste refaz com as mesmas fotos e soma as correções. Banco, IA e
 * Telegram FALSOS.
 */
function montar() {
  const linhas: Array<{ id: number; chatId: string; chave: string | null; texto: string; criadoEm: Date }> = [];
  const prisma = {
    equipeMensagem: {
      create: jest.fn(async ({ data }: { data: { chatId: string; chave?: string; texto: string } }) => { linhas.push({ id: linhas.length + 1, chatId: data.chatId, chave: data.chave ?? null, texto: data.texto, criadoEm: new Date() }); return {}; }),
      deleteMany: jest.fn(async ({ where }: { where: { chatId: string; chave: { startsWith: string } } }) => {
        for (let i = linhas.length - 1; i >= 0; i--) if (linhas[i].chatId === where.chatId && linhas[i].chave?.startsWith(where.chave.startsWith)) linhas.splice(i, 1);
        return {};
      }),
      findFirst: jest.fn(async ({ where }: { where: { chatId: string; chave: { startsWith: string } } }) =>
        linhas.filter((l) => l.chatId === where.chatId && l.chave?.startsWith(where.chave.startsWith)).sort((a, b) => b.id - a.id)[0] ?? null),
      findMany: jest.fn(async () => []),
      count: jest.fn(async () => 0),
    },
  };
  const config = { get: (k: string) => ({ EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
  const chamadas: Array<{ refs: string[]; instrucoes: string }> = [];
  const mockup = { gerarDeReferencias: jest.fn(async (_u: number, refs: Array<{ bytes: Buffer }>, instrucoes: string) => {
    chamadas.push({ refs: refs.map((r) => r.bytes.toString()), instrucoes });
    return [{ vista: 'frente', png: Buffer.from('f') }, { vista: 'costas', png: Buffer.from('c') }, { vista: 'conjunto', png: Buffer.from('j') }];
  }) };
  const svc = new EquipeService(prisma as never, config as never, {} as never, {} as never, {} as never, {} as never, {} as never, mockup as never);
  const s = svc as unknown as Record<string, unknown>;
  s.postar = async () => undefined;
  s.enviarArquivo = async () => undefined;
  const ctx = (anexos: unknown[] = []) => ({ persona: 'engenharia', user: { sub: 1, usuario: 'herberth', nome: 'Herberth', acesso: 'total', empresaId: 1 }, chatId: '-5', grupo: true, registro: [] as string[], anexos });
  const gerar = (c: unknown, input: Record<string, unknown>) =>
    (s.ferramentasDaEquipe as (c: unknown) => Array<{ def: { name: string }; run: (e: number, i: Record<string, unknown>) => Promise<Record<string, unknown>> }>).call(svc, c)
      .find((t) => t.def.name === 'gerar_mockup')!.run(1, input);
  return { svc, chamadas, ctx, gerar, priv: s as { oQueJaTem(c: string): Promise<string> } };
}

const foto = (txt: string) => ({ nome: `${txt}.jpg`, mediaType: 'image/jpeg', data: Buffer.from(txt).toString('base64') });

describe('mockup em andamento: correção sem pedir a foto de novo', () => {
  it('1ª geração com a foto; ajuste SEM foto refaz com a mesma referência e soma as correções', async () => {
    const { chamadas, ctx, gerar, priv } = montar();
    await gerar(ctx([foto('FRENTE-BK'), foto('COSTAS-BK')]), { peca: 'camiseta BK', instrucoes: 'Faixa de 4 cores na lateral; gola vermelha.' });
    expect(await priv.oQueJaTem('-5')).toMatch(/camiseta BK.*2 foto/);

    const r = await gerar(ctx(), { refazer: true, instrucoes: 'Tirar o círculo prata perto da barra; logo BK bordado no peito.' });
    expect(r.ok).toBe(true);
    expect(chamadas[1].refs).toEqual(['FRENTE-BK', 'COSTAS-BK']);
    expect(chamadas[1].instrucoes).toMatch(/Faixa de 4 cores[\s\S]*CORREÇÕES PEDIDAS[\s\S]*1\. Tirar o círculo prata/);

    await gerar(ctx(), { refazer: true, instrucoes: 'Logo um pouco maior.' });
    expect(chamadas[2].instrucoes).toMatch(/1\. Tirar o círculo prata[\s\S]*2\. Logo um pouco maior/);
    expect(chamadas[2].refs).toEqual(['FRENTE-BK', 'COSTAS-BK']);
  });

  it('peça nova com foto nova começa do zero (não herda as correções da anterior)', async () => {
    const { chamadas, ctx, gerar } = montar();
    await gerar(ctx([foto('CAMISETA')]), { peca: 'camiseta', instrucoes: 'a' });
    await gerar(ctx(), { refazer: true, instrucoes: 'correção da camiseta' });
    await gerar(ctx([foto('CALCA')]), { peca: 'calça', instrucoes: 'calça cargo' });
    expect(chamadas[2]).toEqual({ refs: ['CALCA'], instrucoes: 'calça cargo' });
  });

  it('reconhece quando o robô pede de novo foto/arquivo', () => {
    expect(pediuDeNovo('Mas preciso das imagens para usar como referência. Manda aí que gero na hora!')).toBe(true);
    expect(pediuDeNovo('Você tem as fotos da camiseta (frente e costas) salvas aí?')).toBe(true);
    expect(pediuDeNovo('Pronto, os 3 mockups estão acima.')).toBe(false);
  });
});
