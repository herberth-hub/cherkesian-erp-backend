/**
 * COTAÇÃO DE FRETE (PDF) — o papel que vai para a transportadora.
 *
 * Tem de levar o que ela precisa para cotar (origem, destino, valor, volumes,
 * medidas, peso, cubagem) e NÃO pode sair incompleto: peça sem peso ou sem
 * embalagem-padrão faz a transportadora cotar um número e cobrar outro.
 */
import { DocumentosService } from './documentos.service';
import { ArquivosService } from '../arquivos/arquivos.service';

const escrito: string[] = [];
jest.mock('./pdf.renderer', () => {
  const real = jest.requireActual('./pdf.renderer');
  return {
    ...real,
    novoDocumento: (titulo: string, numero: string) => {
      const doc = real.novoDocumento(titulo, numero);
      const textoReal = doc.text.bind(doc);
      doc.text = (t: unknown, ...resto: unknown[]) => { escrito.push(String(t)); return textoReal(t as never, ...(resto as [])); };
      return doc;
    },
    textoBloco: (d: unknown, t: string) => { escrito.push(t); return real.textoBloco(d, t); },
  };
});
beforeEach(() => { escrito.length = 0; });
const tem = (s: string) => escrito.some((t) => t.includes(s));
const depoisDe = (ancora: string, n: number) => { const i = escrito.indexOf(ancora); return i < 0 ? [] : escrito.slice(i + 1, i + 1 + n); };

const FILIAL = {
  id: 3, nome: 'HC QUALITY CORPORATE LTDA', nomeFantasia: 'HC QUALITY', cnpj: '45704956000102',
  logradouro: 'Rua São João do Araguaia', numeroEndereco: '477', bairro: 'Jardim California',
  municipio: 'Barueri', uf: 'SP', cep: '06409-060', telefone: '11976208741', logo: null,
};
const CLIENTE = {
  id: 27, empresaId: 1, nome: 'CLIENTE DE MINAS LTDA', cnpjCpf: '11222333000144', telefone: null,
  logradouro: 'Av. Afonso Pena', numeroEndereco: '1000', bairro: 'Centro', municipio: 'Belo Horizonte', uf: 'MG', cep: '30130-003', cidadeUf: null,
};
const FARDO = { id: 2, empresaId: 1, tipo: 'fardo', nome: 'Fardo Canelinha', pesoVazio: 0.2, comprimento: 60, largura: 26, altura: 50, capacidade: 60, ativo: true };
const PRODUTO = { id: 9, empresaId: 1, codigo: 'PRD-CAM-0198', descricao: 'CAMISETA', pesoUnitario: 0.18, pesoPorTamanho: null, caixaId: null, pecasPorCaixa: null, fardoId: 2, pecasPorFardo: 60 };

function servico(over: { produto?: Record<string, unknown>; pedido?: Record<string, unknown> } = {}) {
  const pedido = {
    id: 300, empresaId: 1, numero: 'PV300', etapa: 'orcamento', clienteId: 27, valorTotal: 2988, embalagemPreferida: null,
    vendedorId: null, criadoPor: 'bruna', clienteUnidadeId: null, instrucoesEntrega: null, filialId: 3,
    cliente: CLIENTE, filial: FILIAL,
    itens: [{ id: 1, produtoId: 9, descricao: 'CAMISETA', cor: 'AZUL ROYAL', quantidade: 120, grade: { P: 40, M: 40, G: 40 }, valorUnit: 24.9 }],
    ...(over.pedido ?? {}),
  };
  const prisma = {
    pedido: { findFirst: () => Promise.resolve(pedido), findUnique: () => Promise.resolve({ filial: { logo: null }, filialId: 3 }) },
    filial: { findFirst: () => Promise.resolve(FILIAL), findUnique: () => Promise.resolve(FILIAL) },
    clienteUnidade: { findUnique: () => Promise.resolve(null) },
    empresa: { findUnique: () => Promise.resolve({ logo: null, pesoEmbalagemUnit: 0.05 }) },
    produto: { findMany: () => Promise.resolve([{ ...PRODUTO, ...(over.produto ?? {}) }]) },
    embalagem: { findMany: () => Promise.resolve([FARDO]) },
  };
  return new DocumentosService(new ArquivosService(), prisma as never, {} as never);
}
const montar = (svc: DocumentosService) =>
  (svc as unknown as { montarPdf: (t: string, r: number, e: number, n: string) => Promise<unknown> }).montarPdf('cotacao_frete', 300, 1, 'CTF-0001');

describe('PDF da cotação de frete', () => {
  it('leva origem, destino, valor, volumes, medidas, peso e cubagem', async () => {
    await montar(servico());
    expect(tem('HC QUALITY')).toBe(true);
    expect(tem('45.704.956/0001-02')).toBe(true);
    expect(tem('Barueri/SP · 06409-060')).toBe(true);
    expect(tem('CLIENTE DE MINAS LTDA')).toBe(true);
    expect(tem('Belo Horizonte/MG · 30130-003')).toBe(true);
    expect(tem('PV300')).toBe(true);
    expect(tem('120 peça(s)')).toBe(true);
    // 120 × 0,18 = 21,6 líquido + 2 fardos × 0,2 + 120 × 0,05 de saquinho = 28,0 kg
    expect(tem('28,0 kg')).toBe(true);
    expect(tem('0,156 m³')).toBe(true);
    // A linha da tabela de volumes: Qtd · Embalagem · Medidas · Peças (por volume) · Peso/volume · Peso total.
    // 120 peças em 2 fardos cheios iguais = uma faixa só, "60 cada".
    expect(depoisDe('PESO TOTAL', 6)).toEqual(['2', 'Fardo · Fardo Canelinha', '60 x 26 x 50', '60 cada', '14,0 kg', '28,0 kg']);
  });

  it('mostra o valor da mercadoria (seguro), mas nenhum preço unitário', async () => {
    await montar(servico());
    expect(escrito.some((t) => /R\$\s2\.988,00/.test(t))).toBe(true);
    expect(escrito.some((t) => /24,90/.test(t))).toBe(false);
  });

  it('resume o conteúdo por produto e cor, sem grade', async () => {
    await montar(servico());
    expect(depoisDe('PEÇAS', 2)).not.toContain('P');
    expect(tem('CAMISETA · AZUL ROYAL')).toBe(true);
  });

  it('entrega em endereço diferente do cadastro: vale a instrução de entrega do pedido', async () => {
    await montar(servico({ pedido: { instrucoesEntrega: { entrega: { razaoSocial: 'CD DO CLIENTE', logradouro: 'Rod. BR-040 km 12', bairro: 'Distrito Industrial', cidade: 'Contagem', uf: 'MG', cep: '32000-000' } } } }));
    expect(tem('CD DO CLIENTE')).toBe(true);
    expect(tem('Contagem/MG · 32000-000')).toBe(true);
    expect(tem('Belo Horizonte/MG')).toBe(false);
  });

  it('RECUSA sair sem peso — e diz o que falta', async () => {
    await expect(montar(servico({ produto: { pesoUnitario: null } })))
      .rejects.toThrow(/Não dá para cotar o frete do PV300.*120 peça\(s\) sem peso/);
  });

  it('RECUSA sair sem embalagem-padrão', async () => {
    await expect(montar(servico({ produto: { fardoId: null, pecasPorFardo: null } })))
      .rejects.toThrow(/120 peça\(s\) sem embalagem-padrão/);
  });
});
