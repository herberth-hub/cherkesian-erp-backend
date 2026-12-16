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

/** PNG 1×1 de verdade (o PDF precisa abrir a imagem). */
function png1x1(): Buffer {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const zlib = require('zlib');
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return (~c) >>> 0; };
  const bloco = (tipo: string, dados: Buffer) => { const t = Buffer.from(tipo); const l = Buffer.alloc(4); l.writeUInt32BE(dados.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, dados]))); return Buffer.concat([l, t, dados, c]); };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), bloco('IHDR', ihdr), bloco('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0]))), bloco('IEND', Buffer.alloc(0))]);
}

describe('ficha técnica com os mockups dentro (16/12/2026: PDF de 3 KB "com os 3 mockups" sem imagem nenhuma)', () => {
  it('enviar_pdf com imagens.mockup põe as 3 vistas guardadas no PDF e informa quantas entraram', async () => {
    const { svc, ctx, gerar } = montar();
    const s = svc as unknown as Record<string, unknown>;
    (s.mockup as { gerarDeReferencias: jest.Mock }).gerarDeReferencias.mockImplementation(async () => ['frente', 'costas', 'conjunto'].map((vista) => ({ vista, png: png1x1() })));
    const pdfs: Buffer[] = [];
    (s.bots as Map<string, unknown>).set('engenharia', { enviarArquivo: async (_c: string, b: Buffer) => { pdfs.push(b); } });
    await gerar(ctx([foto('FRENTE-BK')]), { peca: 'camiseta BK', instrucoes: 'x' });
    const pdfTool = (s.ferramentasDaEquipe as (c: unknown) => Array<{ def: { name: string }; run: (e: number, i: Record<string, unknown>) => Promise<Record<string, unknown>> }>).call(svc, ctx()).find((t) => t.def.name === 'enviar_pdf')!;
    const r = await pdfTool.run(1, { titulo: 'Ficha técnica - camiseta BK', secoes: [{ titulo: 'Mockups', imagens: { mockup: ['frente', 'costas', 'conjunto'] } }, { titulo: 'Medidas', texto: 'A confirmar' }] });
    expect(r).toMatchObject({ ok: true, imagensNoPdf: 3 });
    expect(pdfs[0].toString('latin1')).toMatch(/\/Subtype \/Image/);
  });

  it('sem mockup guardado: o PDF sai, mas diz que a imagem NÃO entrou (não deixa o robô inventar)', async () => {
    const { svc, ctx } = montar();
    const s = svc as unknown as Record<string, unknown>;
    (s.bots as Map<string, unknown>).set('engenharia', { enviarArquivo: async () => undefined });
    const pdfTool = (s.ferramentasDaEquipe as (c: unknown) => Array<{ def: { name: string }; run: (e: number, i: Record<string, unknown>) => Promise<Record<string, unknown>> }>).call(svc, ctx()).find((t) => t.def.name === 'enviar_pdf')!;
    const r = await pdfTool.run(1, { titulo: 'Ficha', secoes: [{ titulo: 'Mockups', imagens: { mockup: ['frente'] } }] });
    expect(r.imagensNoPdf).toBe(0);
    expect(String(r.naoEntrou)).toMatch(/mockup frente/);
  });

  it('um mockup por resposta e um por vez no chat', async () => {
    const { chamadas, ctx, gerar } = montar();
    const c = ctx([foto('A')]);
    expect((await gerar(c, { instrucoes: 'x' })).ok).toBe(true);
    expect(String((await gerar(c, { instrucoes: 'x' })).erro)).toMatch(/JÁ foi gerado nesta resposta/);
    expect(chamadas).toHaveLength(1);
  });
});
