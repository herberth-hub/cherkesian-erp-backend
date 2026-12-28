import { DadosEtiquetaComposicao, LoteMaterialOp, montarZplComposicao, montarZplLote, montarZplPar, rotuloLote, textoQrLote } from './etiqueta-composicao';

const D: DadosEtiquetaComposicao = {
  fabricante: { nome: 'HC QUALITY', cnpj: '45704956000102', telefone: '(11) 4704-2309' },
  op: 'OP-0367', codigoProduto: 'PRD-CAL-0054', composicao: '100% Poliéster',
  tamanho: 'G', quantidade: 3, data: new Date('2026-12-28T12:00:00Z'),
};
const LOTE: LoteMaterialOp = {
  materialId: 1143, codigo: 'MP-TEC-0307', descricao: 'OXFORD', movimentoId: 641,
  documento: 'NF SEM NF · DOC 021512', fornecedor: 'Eurotextil', data: '2026-12-23',
};

describe('etiqueta de lote (o par da composição)', () => {
  it('o QR é texto legível com OP, tamanho e lote da matéria-prima', () => {
    const t = textoQrLote(D, [LOTE]);
    expect(t).toContain('OP: OP-0367');
    expect(t).toContain('Tamanho: G');
    expect(t).toContain('MP-TEC-0307 · NF SEM NF · DOC 021512 · Eurotextil · 23/12/2026');
    expect(t).not.toContain('{');
  });

  it('sem lote informado, o QR diz isso — não inventa', () => {
    expect(textoQrLote(D, [])).toContain('nao informado no corte');
    expect(montarZplLote(D, [])).toContain('LOTE NAO INFORMADO');
  });

  it('rotuloLote ignora fornecedor ausente', () => {
    expect(rotuloLote({ ...LOTE, fornecedor: null })).toBe('MP-TEC-0307 · NF SEM NF · DOC 021512 · 23/12/2026');
  });

  it('o par sai intercalado: composição, lote, composição, lote…', () => {
    const z = montarZplPar(D, [LOTE]);
    const blocos = z.split('^XZ').filter((b) => b.includes('^XA'));
    expect(blocos).toHaveLength(6);
    expect(blocos.map((b) => (b.includes('RASTREIO') ? 'L' : 'C')).join('')).toBe('CLCLCL');
    expect(z).not.toMatch(/\^PQ[2-9]/);
  });

  it('a composição do par sai sem QR (o QR mora na etiqueta de lote)', () => {
    expect(montarZplComposicao(D, { semQr: true })).not.toContain('^BQN');
    expect(montarZplLote(D, [LOTE])).toContain('^BQN');
  });

  it('quebra de linha no QR do ZPL vai em hexa (^FH), não quebra o comando', () => {
    const z = montarZplLote(D, [LOTE]);
    const campoQr = z.split('\n').find((l) => l.includes('^BQN'))!;
    expect(campoQr).toContain('\\0D\\0A');
  });
});
