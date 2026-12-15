import { EquipeService } from './equipe.service';
import { latin1, nomeArquivo, relatorioPdf } from './relatorio-pdf';

describe('equipe: relatório em PDF no chat', () => {
  it('gera PDF com tabela longa (quebra página) e tira emoji', async () => {
    const linhas = Array.from({ length: 120 }, (_, i) => [`PV${200 + i}`, 'JALECO BRANCO UNISSEX M.L', String(100 + i), 'em produção']);
    const pdf = await relatorioPdf({ titulo: 'Pedidos INTS — Bicas ✅', autor: 'Ricardo · Diretor', secoes: [{ titulo: 'Resumo', texto: '🟢 5 em produção' }, { tabela: { colunas: ['Pedido', 'Produto', 'Qtd', 'Situação'], linhas } }] });
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    expect(pdf.length).toBeGreaterThan(3000);
    expect(latin1('🟢 ok — já')).toBe(' ok - já');
    expect(nomeArquivo('Pedidos INTS — Bicas')).toMatch(/^Pedidos-INTS-Bicas-\d{4}-\d\d-\d\d\.pdf$/);
  });

  it('enviar_pdf manda o arquivo pelo robô do agente', async () => {
    const enviados: Array<{ nome: string; tam: number }> = [];
    const bot = { enviarArquivo: jest.fn(async (_c: unknown, b: Buffer, nome: string) => { enviados.push({ nome, tam: b.length }); }) };
    const svc = new EquipeService({} as never, { get: () => undefined } as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    (svc as unknown as { bots: Map<string, unknown> }).bots.set('diretor', bot);
    const ctx = { persona: 'diretor', user: { usuario: 'admin', acesso: 'total', empresaId: 1, sub: 1 }, chatId: '-100', grupo: true, registro: [] as string[] };
    const lista = (svc as unknown as { ferramentasDaEquipe: (c: unknown) => Array<{ def: { name: string }; run: (e: number, i: Record<string, unknown>) => Promise<Record<string, unknown>> }> }).ferramentasDaEquipe(ctx);
    const f = lista.find((x) => x.def.name === 'enviar_pdf')!;
    expect(await f.run(1, { titulo: 'X', secoes: [] })).toHaveProperty('erro');
    const r = await f.run(1, { titulo: 'Pedidos INTS Bicas', secoes: [{ tabela: { colunas: ['Pedido'], linhas: [['PV246']] } }] });
    expect(r.ok).toBe(true);
    expect(enviados[0].nome).toMatch(/^Pedidos-INTS-Bicas-.*\.pdf$/);
    expect(ctx.registro[0]).toContain('PDF enviado');
  });
});
