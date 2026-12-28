import { DadosEtiquetaComposicao, LoteMaterialOp, montarZplComposicao, montarZplLote, montarZplPar, rotuloLote, rotulosLotes, textoQrLote } from './etiqueta-composicao';
import { assinarRastreio, conferirRastreio, urlRastreio } from '../rastreio/rastreio.util';
import { paginaRastreio } from '../rastreio/pagina';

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
    expect(t).toContain('NF SEM NF · DOC 021512');
    expect(t).not.toContain('Eurotextil');
    expect(t).not.toContain('{');
  });

  it('sem lote informado, o QR diz isso — não inventa', () => {
    expect(textoQrLote(D, [])).toContain('nao informado no corte');
    expect(montarZplLote(D, [])).toContain('LOTE NAO INFORMADO');
  });

  it('etiqueta mostra só NF e lote do tecido — nunca o fornecedor', () => {
    expect(rotuloLote(LOTE)).toBe('NF SEM NF · DOC 021512');
    expect(rotuloLote({ ...LOTE, documento: 'NF 139104', lote: '4521' })).toBe('NF 139104 · LOTE 4521');
    const z = montarZplLote(D, [{ ...LOTE, documento: 'NF 139104', lote: '4521' }]);
    expect(z).toContain('NF 139104 · LOTE 4521');
    expect(z).not.toContain('Eurotextil');
  });

  it('malha e gola da mesma NF viram uma linha só', () => {
    expect(rotulosLotes([{ ...LOTE, documento: 'NF 139104' }, { ...LOTE, materialId: 2, documento: 'NF 139104' }])).toEqual(['NF 139104']);
  });

  it('com url, o QR guarda o link da página de rastreio (não texto que vira pesquisa)', () => {
    const url = urlRastreio(667, 'G', 'segredo-teste', 'https://portal.exemplo');
    expect(url).toBe(`https://portal.exemplo/api/v1/rastreio/667/G/${assinarRastreio(667, 'G', 'segredo-teste')}`);
    expect(textoQrLote(D, [LOTE], url)).toBe(url);
    expect(montarZplLote(D, [LOTE], url)).toContain(`^FDLA,${url}^FS`);
  });

  it('link adulterado não abre a peça de outra OP', () => {
    const sig = assinarRastreio(667, 'G', 's');
    expect(conferirRastreio('667', 'G', sig, 's')).toEqual({ opId: 667, tamanho: 'G' });
    expect(conferirRastreio('668', 'G', sig, 's')).toBeNull();
    expect(conferirRastreio('667', 'GG', sig, 's')).toBeNull();
    expect(conferirRastreio('667', '_', assinarRastreio(667, '', 's'), 's')).toEqual({ opId: 667, tamanho: '' });
  });

  it('a página pública traz OP, tamanho, composição, símbolos e lote — sem fornecedor', () => {
    const h = paginaRastreio({
      fabricante: { nome: 'HC QUALITY', cnpj: '45704956000102' }, op: 'OP-0360', tamanho: 'G', cor: 'Preto',
      produto: { codigo: 'PRD-CAM-1', descricao: 'Polo Preta', composicao: '100% Poliéster' },
      conservacao: '40;nao;nao;150;nao;varal-sombra', lotes: ['NF 139104 · LOTE 4521'],
    });
    expect(h).toContain('OP-0360');
    expect(h).toContain('NF 139104 · LOTE 4521');
    expect(h).toContain('Lavar a até 40 °C');
    expect(h).toContain('Secar em varal, à sombra');
    expect(h).toContain('45.704.956/0001-02');
    expect(h).toContain('window.print()');
    expect(h).not.toMatch(/magic|eurotextil/i);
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
