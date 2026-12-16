import { EquipeService } from './equipe.service';

/**
 * Book mandado no chat fica guardado (15/12/2026: o PDF do BK chegou às 16h31 e
 * às 18h38 o Eduardo ainda pedia "os prints" — só via arquivo da mesma mensagem).
 * Banco e Telegram FALSOS.
 */
function montar() {
  const linhas: Array<{ id: number; chatId: string; chave: string | null; texto: string; criadoEm: Date }> = [];
  const prisma = {
    equipeMensagem: {
      create: jest.fn(async ({ data }: { data: { chatId: string; chave?: string; texto: string } }) => {
        if (data.chave && linhas.some((l) => l.chave === data.chave)) throw new Error('unique');
        linhas.push({ id: linhas.length + 1, chatId: data.chatId, chave: data.chave ?? null, texto: data.texto, criadoEm: new Date() });
        return {};
      }),
      findMany: jest.fn(async ({ where, take }: { where: { chatId: string; chave: { startsWith: string } }; take?: number }) =>
        linhas.filter((l) => l.chatId === where.chatId && l.chave?.startsWith(where.chave.startsWith)).sort((a, b) => b.id - a.id).slice(0, take ?? 99)),
    },
  };
  const config = { get: (k: string) => ({ EQUIPE_ROTINAS: 'off' } as Record<string, string>)[k] };
  const svc = new EquipeService(prisma as never, config as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  const baixados: string[] = [];
  const bot = { baixar: jest.fn(async (id: string) => { baixados.push(id); return { base64: Buffer.from('%PDF ' + id).toString('base64'), caminho: 'documents/x.pdf' }; }) };
  ((svc as unknown as Record<string, unknown>).bots as Map<string, unknown>).set('diretor', bot);
  const priv = svc as unknown as {
    registrarModelos(robo: string, chatId: string, autor: string, msg: unknown): Promise<void>;
    modeloDoChat(ctx: unknown, nome?: string): Promise<{ nome: string; data: string } | { erro: string }>;
    fotosDoChat(chatId: string, n: number): Promise<Array<{ nome: string; mediaType: string }>>;
  };
  return { priv, linhas, baixados };
}

const doc = (id: number, nome: string, mime = 'application/pdf') => ({ message_id: id, chat: { id: -5, type: 'group' }, date: 1, document: { file_id: `F${id}`, file_name: nome, mime_type: mime } });

describe('PDF/PowerPoint guardado no chat para o Eduardo', () => {
  it('guarda o book e abre depois, num pedido sem anexo; com nome, acha o arquivo certo', async () => {
    const { priv, linhas, baixados } = montar();
    await priv.registrarModelos('diretor', '-5', 'Herberth', doc(10, 'BOOK BK 2025.pdf'));
    await priv.registrarModelos('diretor', '-5', 'Herberth', doc(11, 'ficha braspress.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'));
    await priv.registrarModelos('diretor', '-5', 'Herberth', { ...doc(12, 'foto.jpg', 'image/jpeg') });
    await priv.registrarModelos('diretor', '-5', 'Herberth', doc(10, 'BOOK BK 2025.pdf')); // mesmo update de novo: não duplica
    expect(linhas.map((l) => l.chave)).toEqual(['arq:-5:10', 'arq:-5:11', 'img:-5:12']); // JPG em arquivo = foto

    const ultimo = await priv.modeloDoChat({ chatId: '-5', anexos: [] });
    expect(ultimo).toMatchObject({ nome: 'ficha braspress.pptx' });
    const bk = await priv.modeloDoChat({ chatId: '-5', anexos: [] }, 'bk');
    expect(bk).toMatchObject({ nome: 'BOOK BK 2025.pdf' });
    expect(baixados).toEqual(['F11', 'F10']);
  });

  it('o arquivo que veio junto com o pedido vale antes do guardado; sem nada, explica', async () => {
    const { priv, baixados } = montar();
    await priv.registrarModelos('diretor', '-5', 'Herberth', doc(10, 'BOOK BK 2025.pdf'));
    const junto = await priv.modeloDoChat({ chatId: '-5', anexos: [{ nome: 'novo.pdf', mediaType: 'application/pdf', data: 'eA==' }] });
    expect(junto).toMatchObject({ nome: 'novo.pdf' });
    expect(baixados).toEqual([]);
    expect(await priv.modeloDoChat({ chatId: '-9', anexos: [] })).toMatchObject({ erro: expect.stringMatching(/Nenhum PDF/) });
  });

  it('fotos mandadas em mensagens anteriores: as últimas N, na ordem em que chegaram (PDF não entra)', async () => {
    const { priv, linhas, baixados } = montar();
    const foto = (id: number) => ({ message_id: id, chat: { id: -5, type: 'group' }, date: 1, photo: [{ file_id: `P${id}p` }, { file_id: `P${id}` }] });
    await priv.registrarModelos('diretor', '-5', 'Herberth', foto(20));
    await priv.registrarModelos('diretor', '-5', 'Herberth', doc(21, 'BOOK.pdf'));
    await priv.registrarModelos('diretor', '-5', 'Herberth', foto(22));
    await priv.registrarModelos('diretor', '-5', 'Herberth', foto(23));
    expect(linhas.map((l) => l.chave)).toEqual(['img:-5:20', 'arq:-5:21', 'img:-5:22', 'img:-5:23']);
    const f = await priv.fotosDoChat('-5', 2);
    expect(f.map((x) => x.nome)).toEqual(['foto-22.jpg', 'foto-23.jpg']);
    expect(f[0].mediaType).toBe('image/jpeg');
    expect(baixados).toEqual(['P22', 'P23']); // a maior resolução de cada foto
  });
});
