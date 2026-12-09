/**
 * POLÍTICA DE EXPEDIÇÃO (PDF) — o papel afixado no setor.
 *
 * Tem de dizer o mesmo que a tela (um texto só) e ler as embalagens e os
 * limites do cadastro/sistema, não de uma redação congelada.
 */
import { DocumentosService } from './documentos.service';
import { ArquivosService } from '../arquivos/arquivos.service';
import { regrasDaPolitica, embalagemEmTexto, medidasEmTexto } from '../embalagens/politica-texto';
import { LIMITE_VOLUME } from '../expedicoes/expedicoes.service';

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
  };
});
beforeEach(() => { escrito.length = 0; });
const tem = (s: string) => escrito.some((t) => t.includes(s));

const CAIXA = { id: 1, empresaId: 1, tipo: 'caixa', nome: 'Caixa Master', pesoVazio: 0.7, comprimento: 61, largura: 40, altura: 36, capacidade: null, ativo: true };
const FARDO = { id: 2, empresaId: 1, tipo: 'fardo', nome: 'Fardo Canelinha', pesoVazio: 0.2, comprimento: 60, largura: 26, altura: 50, capacidade: 60, ativo: true };
const LIM = { caixa: LIMITE_VOLUME.caixa, fardo: LIMITE_VOLUME.fardo };

function montar(embalagens: unknown[], primeira: { geradoEm: Date } | null = null) {
  const prisma = {
    embalagem: { findMany: () => Promise.resolve(embalagens) }, empresa: { findUnique: () => Promise.resolve({ logo: null }) },
    documento: { findFirst: () => Promise.resolve(primeira) },
  };
  const svc = new DocumentosService(new ArquivosService(), prisma as never, {} as never);
  return (svc as unknown as { montarPdf: (t: string, r: number, e: number, n: string) => Promise<{ bufferedPageRange?: () => { count: number } }> })
    .montarPdf('politica_expedicao', 1, 1, 'POL-0001');
}

describe('texto da política', () => {
  it('descreve a embalagem pelo cadastro', () => {
    expect(medidasEmTexto(CAIXA)).toBe('61 × 40 × 36 cm');
    expect(embalagemEmTexto(FARDO)).toBe('Fardo Canelinha (fardo) — 60 × 26 × 50 cm · 0,2 kg vazia');
    expect(medidasEmTexto({ ...CAIXA, altura: null })).toBeNull();
  });
  it('as regras citam as embalagens e os limites reais, não números fixos', () => {
    const r = regrasDaPolitica([CAIXA, FARDO], { caixa: 40, fardo: 80 });
    expect(r.map((x) => x.titulo)).toEqual(['Embalagem-padrão', 'Cadastro do produto', 'Orçamento e pedido', 'Cotação de frete', 'Conferência']);
    expect(r[0].texto).toContain('Caixa Master (caixa) — 61 × 40 × 36 cm');
    expect(r[4].texto).toContain('40 peças por caixa e 80 por fardo');
  });
  it('sem embalagem cadastrada, diz isso em vez de inventar uma', () => {
    expect(regrasDaPolitica([], LIM)[0].texto).toContain('nenhuma embalagem cadastrada');
  });
});

describe('PDF da política de expedição', () => {
  it('traz as embalagens-padrão com medidas, peso e o limite por volume', async () => {
    await montar([CAIXA, FARDO]);
    expect(tem('Caixa Master')).toBe(true);
    expect(tem('61 × 40 × 36 cm')).toBe(true);
    expect(tem('0,7 kg')).toBe(true);
    expect(tem(`até ${LIM.caixa} peças`)).toBe(true);
    expect(tem(`até ${LIM.fardo} peças`)).toBe(true);
  });
  it('traz as MESMAS regras da tela, numeradas', async () => {
    await montar([CAIXA, FARDO]);
    regrasDaPolitica([CAIXA, FARDO], LIM).forEach((r, i) => {
      expect(tem(`${i + 1}. ${r.titulo}`)).toBe(true);
      expect(escrito).toContain(r.texto);
    });
  });
  it('tem vigência e linha de aprovação da diretoria', async () => {
    await montar([CAIXA, FARDO]);
    expect(tem('Em vigor a partir de')).toBe(true);
    expect(tem('Diretoria')).toBe(true);
  });
  it('reimpressa depois, a vigência continua sendo a da 1ª emissão', async () => {
    await montar([CAIXA, FARDO], { geradoEm: new Date('2026-12-09T15:00:00Z') });
    expect(tem('Em vigor a partir de 09/12/2026')).toBe(true);
  });
  it('sai mesmo sem embalagem cadastrada (e diz que falta)', async () => {
    await montar([]);
    expect(tem('Nenhuma embalagem cadastrada')).toBe(true);
  });
});
