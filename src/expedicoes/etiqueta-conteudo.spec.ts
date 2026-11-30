/**
 * O conteúdo da etiqueta de expedição é o que está NO PACOTE.
 *
 * Caso real: EXP-0191 (PV141) saiu com 33 peças bipadas e NF de 33, mas a
 * etiqueta, impressa antes do faturamento parcial, listava o pedido inteiro (41).
 */
import { ExpedicoesService } from './expedicoes.service';
import { ArquivosService } from '../arquivos/arquivos.service';

const CLIENTE = { id: 9, empresaId: 1, nome: 'INTS', logradouro: 'AV X', cidadeUf: 'BICAS/MG', cep: '32920000', cnpjCpf: '11344038003113' };
const PEDIDO_ITENS = [
  { produtoId: 105, descricao: 'Camiseta Polo Operacional', cor: 'BRANCO', quantidade: 14, grade: { G: 6, M: 2, P: 2, PP: 4 } },
  { produtoId: 109, descricao: 'JALECO BRANCO UNISSEX M.L', cor: 'BRANCO', quantidade: 7, grade: { G: 2, P: 1, PP: 4 } },
];

function servico(exp: Record<string, unknown>) {
  const prisma = {
    expedicao: { findUnique: () => Promise.resolve({ id: 220, numero: 'EXP-0191', clienteId: 9, pedidoId: 173, nf: null, loteId: null, volumes: 1, pecas: 0, ...exp }) },
    cliente: { findUnique: () => Promise.resolve(CLIENTE) },
    notaFiscal: { findFirst: () => Promise.resolve(null) },
    pedido: { findUnique: () => Promise.resolve({ id: 173, numero: 'PV141', itens: PEDIDO_ITENS, filial: null }) },
    produto: { findMany: () => Promise.resolve([{ id: 105, codigo: 'PRD-CAM-0041' }, { id: 109, codigo: 'PRD-JAL-0001' }]) },
  };
  return new ExpedicoesService(prisma as never, {} as never, new ArquivosService());
}

type Etq = { totalPecas: number; previa: boolean; itens: Array<{ codigo: string; descricao: string; quantidade: number; grade: string }> };

describe('etiqueta de expedição: conteúdo', () => {
  it('com caixas bipadas, lista só o que foi bipado (e não o pedido inteiro)', async () => {
    const r = (await servico({
      itens: null,
      caixas: [{ numero: 1, pecas: 4, conteudo: [
        { descricao: 'Camiseta Polo Operacional', cor: 'BRANCO', tamanho: 'G', qtd: 1 },
        { descricao: 'Camiseta Polo Operacional', cor: 'BRANCO', tamanho: 'PP', qtd: 2 },
        { descricao: 'JALECO BRANCO UNISSEX M.L', cor: 'BRANCO', tamanho: 'P', qtd: 1 },
      ] }],
    }).etiqueta(220, 1)) as unknown as Etq;
    expect(r.totalPecas).toBe(4);
    expect(r.previa).toBe(false);
    const polo = r.itens.find((i) => i.descricao.startsWith('Camiseta Polo'))!;
    expect(polo.codigo).toBe('PRD-CAM-0041');
    expect(polo.quantidade).toBe(3);
    expect(polo.grade).toContain('G: 1');
  });

  it('sem caixas, usa o snapshot da expedição', async () => {
    const r = (await servico({ caixas: null, itens: [{ produtoId: 105, descricao: 'Camiseta Polo Operacional', quantidade: 9, grade: { G: 1, M: 2, P: 2, PP: 4 } }] }).etiqueta(220, 1)) as unknown as Etq;
    expect(r.totalPecas).toBe(9);
    expect(r.previa).toBe(false);
  });

  it('sem caixas nem snapshot, cai no pedido e marca como PRÉVIA', async () => {
    const r = (await servico({ caixas: null, itens: null }).etiqueta(220, 1)) as unknown as Etq;
    expect(r.totalPecas).toBe(21);
    expect(r.previa).toBe(true);
  });
});
