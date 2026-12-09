/**
 * DECLARAÇÃO DE CONTEÚDO (PDF) — tem de trazer a GRADE do que está indo.
 *
 * É o papel que viaja com a mercadoria quando a remessa sai sem NF-e. O cliente
 * confere por tamanho; "50 peças em 1 volume" não deixa conferir nada. A
 * DEC-0020 (EXP-0213) saiu assim porque a expedição foi lançada pelo formulário
 * manual, sem pedido — embora as 50 peças estivessem bipadas na conferência.
 */
import { DocumentosService } from './documentos.service';
import { ArquivosService } from '../arquivos/arquivos.service';

// Captura tudo que foi ESCRITO no PDF, mantendo o desenho real.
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

const tem = (re: RegExp | string) => escrito.some((t) => (typeof re === 'string' ? t.includes(re) : re.test(t)));
/** As células de uma linha da tabela, na ordem em que foram desenhadas, a partir de um texto-âncora. */
const depoisDe = (ancora: string, n: number) => { const i = escrito.indexOf(ancora); return i < 0 ? [] : escrito.slice(i + 1, i + 1 + n); };

const FILIAL = {
  id: 3, nome: 'HC QUALITY CORPORATE IMPORTACAO E EXPORTACAO LTDA', nomeFantasia: 'HC QUALITY', cnpj: '45704956000102',
  inscricaoEstadual: '206.962.302.119', logradouro: 'Rua São João do Araguaia', numeroEndereco: '477', bairro: 'Jardim California',
  municipio: 'Barueri', uf: 'SP', cep: '06409-060', telefone: '11976208741', logo: null,
};
const CLIENTE = {
  id: 27, empresaId: 1, nome: 'IRMANDADE DA SANTA CASA', cnpjCpf: '47.708.771/0024-98',
  logradouro: 'Av. Maranhão', numeroEndereco: '451', bairro: 'Indaiá', municipio: 'Caraguatatuba', uf: 'SP', cep: '11660-690', cidadeUf: 'Caraguatatuba/SP',
};

type Un = { codigo: string; produtoId: number | null; descricao: string; cor: string; tamanho: string };
const etiquetas = (n: number, tamanho: string, prefixo = 'UN'): Un[] => Array.from({ length: n }, (_, i) => ({
  codigo: `${prefixo}-${tamanho}-${i + 1}`, produtoId: 122, descricao: 'CONJUNTO PRIVATIVO - TECNICO ENFERMAGEM', cor: 'AZUL CLARO', tamanho,
}));

function expedicao(over: Record<string, unknown> = {}) {
  return {
    id: 246, numero: 'EXP-0213', pedidoId: null, clienteId: 27, endereco: null, cidadeUf: null, cep: null, nf: null,
    transportadora: null, rastreio: 'BRMXFB8GUUCK', rastreioTransp: null, volumes: 1, pecas: 50, pecasConferidas: 50,
    itens: null, caixas: null, conferidoPor: 'ISRAEL.LUCAS', conferidoEm: new Date('2026-12-08T23:22:25Z'),
    data: new Date('2026-12-08T23:08:10Z'), ...over,
  };
}

function servico(exp: Record<string, unknown>, unidades: Un[] = [], pedido: Record<string, unknown> | null = null) {
  const prisma = {
    expedicao: { findUnique: () => Promise.resolve(exp) },
    cliente: { findUnique: () => Promise.resolve(CLIENTE) },
    pedido: { findUnique: () => Promise.resolve(pedido) },
    filial: { findUnique: () => Promise.resolve(FILIAL), findFirst: () => Promise.resolve(FILIAL) },
    empresa: { findUnique: () => Promise.resolve({ logo: null }) },
    unidadeEstoque: {
      findMany: ({ where }: { where: { codigo: { in: string[] } } }) => Promise.resolve(unidades.filter((u) => where.codigo.in.includes(u.codigo))),
    },
    produto: {
      findMany: () => Promise.resolve([{ id: 122, codigo: 'PRD-CON-0006', equivalenteId: null }]),
    },
  };
  return new DocumentosService(new ArquivosService(), prisma as never, {} as never);
}

const montar = (svc: DocumentosService) =>
  (svc as unknown as { montarPdf: (t: string, r: number, e: number, n: string) => Promise<unknown> })
    .montarPdf('declaracao_conteudo', 246, 1, 'DEC-0020');

describe('declaração de conteúdo — a grade do que está indo', () => {
  // O caso que o Herberth fotografou: DEC-0020 / EXP-0213.
  it('expedição manual, sem pedido: sai a grade bipada (P 41 · G2 1 · G3 8), não só "50 peças"', async () => {
    const un = [...etiquetas(41, 'P'), ...etiquetas(1, 'G2'), ...etiquetas(8, 'G3')];
    await montar(servico(expedicao({ caixas: [{ numero: 1, tipo: 'caixa', pecas: 50, codigos: un.map((u) => u.codigo) }] }), un));

    expect(tem('Conteúdo da remessa · 50 peça(s)'.toUpperCase())).toBe(true);
    // cabeçalho da grade: tamanhos na ordem da escada + TOTAL da linha
    expect(depoisDe('COR', 4)).toEqual(['P', 'G2', 'G3', 'TOTAL']);
    // a linha do item: código, descrição, cor, quantidade por tamanho e o total
    expect(depoisDe('PRD-CON-0006', 6)).toEqual(['CONJUNTO PRIVATIVO - TECNICO ENFERMAGEM', 'AZUL CLARO', '41', '1', '8', '50']);
    expect(tem('Total: 50 peça(s) em 1 volume(s).')).toBe(true);
    // diz de onde veio a contagem
    expect(tem(/Grade apurada na conferência.*ISRAEL\.LUCAS.*08\/12\/2026/)).toBe(true);
    expect(tem('não foram detalhados')).toBe(false);
    expect(tem('Atenção: a expedição registra')).toBe(false);
  });

  it('não leva valores — documento sem NF que declara preço vira discussão fiscal', async () => {
    await montar(servico(expedicao({
      itens: [{ pedidoItemId: 1, produtoId: 122, descricao: 'CONJUNTO', cor: 'AZUL CLARO', quantidade: 50, valorUnit: 89.9, grade: { P: 41, G2: 1, G3: 8 } }],
    })));
    expect(tem('V.UN')).toBe(false);
    expect(tem('V.TOTAL')).toBe(false);
    expect(tem(/R\$/)).toBe(false);
    expect(tem('89')).toBe(false);
    expect(depoisDe('COR', 4)).toEqual(['P', 'G2', 'G3', 'TOTAL']);
  });

  it('vários volumes: diz o que vai dentro de cada caixa/fardo, e conta os volumes MONTADOS', async () => {
    const a = etiquetas(2, 'P', 'A'); const b = etiquetas(3, 'M', 'B');
    await montar(servico(expedicao({
      pecas: 5, pecasConferidas: 5, volumes: 1, // o campo digitado ficou para trás
      caixas: [
        { numero: 1, tipo: 'caixa', pecas: 2, codigos: a.map((u) => u.codigo) },
        { numero: 2, tipo: 'fardo', pecas: 3, codigos: b.map((u) => u.codigo) },
      ],
    }), [...a, ...b]));
    expect(tem('CONTEÚDO POR VOLUME')).toBe(true);
    expect(depoisDe('Caixa 1', 2)).toEqual(['CONJUNTO PRIVATIVO - TECNICO ENFERMAGEM · AZUL CLARO — P: 2', '2']);
    expect(depoisDe('Fardo 2', 2)).toEqual(['CONJUNTO PRIVATIVO - TECNICO ENFERMAGEM · AZUL CLARO — M: 3', '3']);
    expect(tem('Total: 5 peça(s) em 2 volume(s).')).toBe(true);
  });

  it('um volume só: não repete o conteúdo numa segunda tabela', async () => {
    const un = etiquetas(4, 'M');
    await montar(servico(expedicao({ pecas: 4, pecasConferidas: 4, caixas: [{ numero: 1, pecas: 4, codigos: un.map((u) => u.codigo) }] }), un));
    expect(tem('CONTEÚDO POR VOLUME')).toBe(false);
  });

  it('a grade soma diferente do que a expedição registra: o papel avisa, não esconde', async () => {
    const un = etiquetas(4, 'M');
    await montar(servico(expedicao({ pecas: 50, pecasConferidas: 4, caixas: [{ numero: 1, pecas: 4, codigos: un.map((u) => u.codigo) }] }), un));
    expect(tem('Atenção: a expedição registra 50 peça(s) e a grade detalhada soma 4.')).toBe(true);
  });

  it('sem retrato, sem pedido e sem bipagem: continua avisando — não inventa item', async () => {
    await montar(servico(expedicao({ pecasConferidas: 0 })));
    expect(tem(/50 peça\(s\) em 1 volume\(s\)\. Os itens desta expedição não foram detalhados/)).toBe(true);
    expect(escrito.includes('TOTAL')).toBe(false); // nenhuma tabela de grade foi desenhada
    expect(escrito.includes('CÓDIGO')).toBe(false);
  });

  it('endereço: o de entrega da expedição; sem ele, o do cadastro — dito como tal', async () => {
    await montar(servico(expedicao()));
    expect(tem('ENDEREÇO (CADASTRO DO CLIENTE)')).toBe(true);
    expect(tem('Av. Maranhão, 451 — Indaiá')).toBe(true);
    expect(tem('Caraguatatuba/SP · 11660-690')).toBe(true);

    escrito.length = 0;
    await montar(servico(expedicao({ endereco: 'Rua da Entrega, 10', cidadeUf: 'Santos/SP', cep: '11000-000' })));
    expect(tem('ENDEREÇO DE ENTREGA')).toBe(true);
    expect(tem('Rua da Entrega, 10')).toBe(true);
    expect(tem('Santos/SP · 11000-000')).toBe(true);
    expect(tem('Av. Maranhão')).toBe(false);
  });
});
