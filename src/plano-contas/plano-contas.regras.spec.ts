import { PLANO_PADRAO, SUGESTOES_CATEGORIA } from './plano-padrao';
import {
  CONTA_SEM_VINCULO,
  compararCodigo,
  conferirArvore,
  contasPadraoParaGravar,
  normalizarCategoria,
  paiDe,
  resolverCategoria,
  resumirDre,
  somarNaArvore,
  validarNovaConta,
  VinculoCategoria,
} from './plano-contas.regras';

const CONTAS = contasPadraoParaGravar(PLANO_PADRAO);
const lancavel = (codigo: string): boolean => CONTAS.some((c) => c.codigo === codigo && !c.sintetica);

describe('plano padrão (cópia do CFO)', () => {
  it('a árvore é íntegra: sem código repetido, sem órfã, classe igual à do grupo', () => {
    expect(conferirArvore(CONTAS)).toEqual([]);
  });

  it('toda sugestão de categoria aponta para conta que existe e recebe lançamento', () => {
    for (const s of SUGESTOES_CATEGORIA) {
      expect({ conceito: s.conceito, ok: lancavel(s.conta) }).toEqual({ conceito: s.conceito, ok: true });
      for (const destino of Object.values(s.destinos || {})) expect(lancavel(destino)).toBe(true);
    }
  });

  it('duas grafias que normalizam igual nunca vão para contas diferentes', () => {
    const visto = new Map<string, string>();
    for (const s of SUGESTOES_CATEGORIA) {
      for (const g of s.grafias) {
        const k = normalizarCategoria(g);
        if (visto.has(k)) expect(visto.get(k)).toBe(s.conta);
        visto.set(k, s.conta);
      }
    }
  });

  it('consórcio e Pronampe são passivo, não despesa — não entram no resultado', () => {
    const conta = (grafia: string) => SUGESTOES_CATEGORIA.find((s) => s.grafias.includes(grafia))!.conta;
    expect(conta('Consórcio')).toBe('2.4.02');
    expect(conta('PRONAMPE - EMPRESTIMO')).toBe('2.4.01');
  });

  it('o que depende de critério fica em conta de espera e diz do que depende', () => {
    const folha = SUGESTOES_CATEGORIA.find((s) => s.grafias.includes('FOLHA DE PAGAMENTO'))!;
    expect(folha.conta).toBe('6.3.99');
    expect(folha.dependeDe).toMatch(/rateio/i);
  });
});

describe('normalizarCategoria', () => {
  it('une acento, caixa e pontuação', () => {
    expect(normalizarCategoria('Matéria-prima')).toBe('materia prima');
    expect(normalizarCategoria('  MATÉRIA   PRIMA ')).toBe('materia prima');
    expect(normalizarCategoria('Facção / Mão de obra')).toBe('faccao mao de obra');
    expect(normalizarCategoria(null)).toBe('');
  });
});

describe('ordem e hierarquia pelo código', () => {
  it('pai vem do código', () => {
    expect(paiDe('5.3.01')).toBe('5.3');
    expect(paiDe('5')).toBeNull();
  });
  it('ordena por número, não por texto', () => {
    expect(['6.2.10', '6.2.9', '6.10', '6.2'].sort(compararCodigo)).toEqual(['6.2', '6.2.9', '6.2.10', '6.10']);
  });
});

describe('validarNovaConta', () => {
  it('aceita subconta nova abaixo de conta sintética e herda classe/natureza', () => {
    const r = validarNovaConta({ codigo: '6.2.13', nome: 'Brindes e presentes' }, CONTAS);
    expect(r).toEqual({ erros: [], classe: 'despesa', natureza: 'devedora' });
  });
  it('recusa código repetido', () => {
    expect(validarNovaConta({ codigo: '6.2.08', nome: 'Outra' }, CONTAS).erros.join(' ')).toMatch(/Já existe/);
  });
  it('recusa conta abaixo de conta que recebe lançamento', () => {
    expect(validarNovaConta({ codigo: '6.2.08.01', nome: 'Papelaria' }, CONTAS).erros.join(' ')).toMatch(/sintética/);
  });
  it('recusa pai inexistente, grupo novo e grupo 9', () => {
    expect(validarNovaConta({ codigo: '6.7.01', nome: 'Solta' }, CONTAS).erros.join(' ')).toMatch(/não existe/);
    expect(validarNovaConta({ codigo: '10', nome: 'Grupo' }, CONTAS).erros.join(' ')).toMatch(/inválido/);
    expect(validarNovaConta({ codigo: '9.7', nome: 'Lucro' }, CONTAS).erros.join(' ')).toMatch(/calculado/);
  });
  it('recusa nome vazio', () => {
    expect(validarNovaConta({ codigo: '6.2.13', nome: ' ' }, CONTAS).erros.join(' ')).toMatch(/nome/);
  });
});

describe('resolverCategoria', () => {
  const mapa = new Map<string, VinculoCategoria>([
    ['materia prima', { contaCodigo: '5.1.01', situacao: 'confirmada' }],
    ['faccao', { contaCodigo: '5.3.01', situacao: 'sugerida' }],
    ['aluguel', { contaCodigo: '6.2.99', situacao: 'sugerida', dependeDe: 'rateio do imóvel' }],
    ['quebrada', { contaCodigo: '6.2', situacao: 'confirmada' }],
  ]);
  it('acha pela grafia normalizada', () => {
    expect(resolverCategoria('MATÉRIA PRIMA', mapa, lancavel)).toEqual({ conta: '5.1.01', situacao: 'confirmada', dependeDe: null });
    expect(resolverCategoria('Facção', mapa, lancavel).situacao).toBe('sugerida');
  });
  it('categoria nova NÃO é adivinhada: vai para não classificado', () => {
    expect(resolverCategoria('COMISSÃO', mapa, lancavel)).toEqual({ conta: CONTA_SEM_VINCULO, situacao: 'sem_vinculo', dependeDe: null });
    expect(resolverCategoria('', mapa, lancavel).situacao).toBe('sem_vinculo');
  });
  it('vínculo para conta sintética é tratado como sem vínculo', () => {
    expect(resolverCategoria('quebrada', mapa, lancavel).situacao).toBe('sem_vinculo');
  });
  it('carrega o motivo da espera', () => {
    expect(resolverCategoria('Aluguel', mapa, lancavel).dependeDe).toBe('rateio do imóvel');
  });
});

describe('somarNaArvore + resumirDre', () => {
  const linhas = somarNaArvore(CONTAS, [
    { conta: '3.1.01', valor: 1000 },
    { conta: '3.1.02', valor: 500 },
    { conta: '3.9.01', valor: 100 }, // devolução
    { conta: '4.1.01', valor: 120 },
    { conta: '4.1.03', valor: 30 },
    { conta: '5.1.01', valor: 400 },
    { conta: '5.3.01', valor: 200 },
    { conta: '6.2.07', valor: 50 },
    { conta: '6.2.99', valor: 25 },
    { conta: '7.2.02', valor: 10 }, // juros pagos
    { conta: '7.1.03', valor: 4 }, // desconto obtido
    { conta: '8.2', valor: 60 }, // acordo
    { conta: '2.4.02', valor: 300 }, // consórcio: não é despesa
    { conta: '6.2', valor: 999 }, // sintética: ignorado
    { conta: '0.0', valor: 999 }, // inexistente: ignorado
  ]);
  const v = (c: string) => linhas.find((l) => l.codigo === c)!.valor;

  it('sobe o total pela árvore', () => {
    expect(v('3.1')).toBe(1500);
    expect(v('5')).toBe(600);
    expect(v('6.2')).toBe(75);
    expect(v('6')).toBe(75);
  });
  it('filha de natureza contrária subtrai (devolução dentro da receita; receita financeira dentro do grupo 7)', () => {
    expect(v('3')).toBe(1400);
    expect(v('7')).toBe(6);
  });
  it('monta as linhas da DRE', () => {
    expect(resumirDre(linhas)).toEqual({
      receitaBruta: 1500,
      devolucoes: 100,
      deducoes: 150,
      receitaLiquida: 1250,
      custos: 600,
      margemBruta: 650,
      despesas: 75,
      resultadoOperacional: 575,
      resultadoFinanceiro: -6,
      outras: -60,
      resultadoAntesIr: 509,
      ativo: 0,
      passivo: 300,
    });
  });
  it('amortização de dívida fica fora do resultado', () => {
    const sem = resumirDre(somarNaArvore(CONTAS, [{ conta: '2.4.02', valor: 300 }]));
    expect(sem.resultadoAntesIr).toBe(0);
    expect(sem.passivo).toBe(300);
  });
});
