/**
 * PLANO DE CONTAS GERENCIAL — regras puras (sem banco).
 *
 * Três decisões que este arquivo faz valer:
 *
 *   1. A HIERARQUIA VEM DO CÓDIGO. `5.3.01` é filha de `5.3`, que é filha de
 *      `5`. Ninguém digita "conta pai": não há como a árvore divergir da
 *      numeração.
 *   2. CATEGORIA SEM VÍNCULO NÃO SOME. Ela cai em 6.2.99 (despesa não
 *      classificada) e aparece na lista de pendências — nunca é adivinhada pelo
 *      nome.
 *   3. A LEITURA NÃO FECHA LUCRO. Enquanto houver valor em conta "…99", vínculo
 *      só sugerido ou nota sem imposto apurado, o resultado sai marcado como
 *      PARCIAL, com o motivo.
 */
import { ClasseConta, ContaPadrao, NaturezaConta } from './plano-padrao';

export interface ContaBase {
  codigo: string;
  nome: string;
  classe: string;
  natureza: string;
  sintetica?: boolean | null;
  naoClassificado?: boolean | null;
  ativa?: boolean | null;
}

export const GRUPOS: Readonly<Record<string, { nome: string; classe: ClasseConta; natureza: NaturezaConta }>> = {
  '1': { nome: 'Ativo', classe: 'ativo', natureza: 'devedora' },
  '2': { nome: 'Passivo', classe: 'passivo', natureza: 'credora' },
  '3': { nome: 'Receita operacional', classe: 'receita', natureza: 'credora' },
  '4': { nome: 'Deduções da receita', classe: 'deducao', natureza: 'devedora' },
  '5': { nome: 'Custos industriais', classe: 'custo', natureza: 'devedora' },
  '6': { nome: 'Despesas operacionais', classe: 'despesa', natureza: 'devedora' },
  '7': { nome: 'Resultado financeiro', classe: 'resultado', natureza: 'devedora' },
  '8': { nome: 'Outras receitas e despesas', classe: 'resultado', natureza: 'devedora' },
  '9': { nome: 'Resultado', classe: 'resultado', natureza: 'devedora' },
};

/** Destino do que não tem vínculo: depois da margem bruta, o lugar conservador. */
export const CONTA_SEM_VINCULO = '6.2.99';
/** Juros e multa pagos por atraso (campo `juros` do título a pagar). */
export const CONTA_JUROS_PAGOS = '7.2.02';
/** Juros e multa de atraso recebidos (campo `juros` do título a receber). */
export const CONTA_JUROS_RECEBIDOS = '3.2.02';

/**
 * Mesma regra do `bnorm` da tela: sem acento, sem caixa, pontuação vira espaço.
 * É o que faz `Matéria-prima`, `MATÉRIA PRIMA` e `materia prima` serem UMA
 * categoria só.
 */
export function normalizarCategoria(valor: string | null | undefined): string {
  return String(valor ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function paiDe(codigo: string): string | null {
  const partes = String(codigo).split('.');
  return partes.length <= 1 ? null : partes.slice(0, -1).join('.');
}

export const nivelDe = (codigo: string): number => String(codigo).split('.').length;
export const grupoDe = (codigo: string): string => String(codigo).split('.')[0];

/** Ordena códigos como números por nível: 5.2 antes de 5.10, 6.2.9 antes de 6.2.10. */
export function compararCodigo(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? -1) - (pb[i] ?? -1);
    if (d) return d;
  }
  return 0;
}

/** Integridade da árvore: usada em teste e antes de semear. */
export function conferirArvore(contas: readonly ContaBase[]): string[] {
  const erros: string[] = [];
  const codigos = new Set<string>();
  for (const c of contas) {
    if (codigos.has(c.codigo)) erros.push(`código duplicado: ${c.codigo}`);
    codigos.add(c.codigo);
  }
  const porCodigo = new Map(contas.map((c) => [c.codigo, c]));
  for (const c of contas) {
    if (!/^[1-9](\.\d{1,3}){0,3}$/.test(c.codigo)) erros.push(`código fora do formato: ${c.codigo}`);
    const pai = paiDe(c.codigo);
    if (pai) {
      const p = porCodigo.get(pai);
      if (!p) erros.push(`${c.codigo} não tem conta pai (${pai})`);
      else if (!p.sintetica) erros.push(`${c.codigo} está abaixo de ${pai}, que não é sintética`);
    } else if (!GRUPOS[c.codigo]) erros.push(`${c.codigo} não é um grupo conhecido`);
    const g = GRUPOS[grupoDe(c.codigo)];
    if (g && c.classe !== g.classe) erros.push(`${c.codigo} está na classe "${c.classe}" e o grupo é "${g.classe}"`);
    if (!String(c.nome || '').trim()) erros.push(`${c.codigo} sem nome`);
    if (c.naoClassificado && c.sintetica) erros.push(`${c.codigo} é "…99" e sintética: nada cairia nela`);
  }
  if (!porCodigo.get(CONTA_SEM_VINCULO)?.naoClassificado) erros.push(`${CONTA_SEM_VINCULO} precisa existir e ser de não classificado`);
  return erros;
}

export interface NovaConta {
  codigo: string;
  nome: string;
  sintetica?: boolean;
}

/**
 * Conta criada na tela. Nasce DENTRO da árvore: precisa de uma conta pai
 * sintética, herda a classe do grupo e a natureza do pai. Grupo novo (nível 1)
 * e linha de resultado (grupo 9) não são criados por aqui — são estrutura da
 * DRE, não cadastro.
 */
export function validarNovaConta(
  nova: NovaConta,
  existentes: readonly ContaBase[],
): { erros: string[]; classe?: string; natureza?: string } {
  const erros: string[] = [];
  const codigo = String(nova.codigo || '').trim();
  const nome = String(nova.nome || '').trim();
  if (!/^[1-9](\.\d{1,3}){1,3}$/.test(codigo)) {
    return { erros: ['Código inválido. Use o formato do plano, ex.: 6.2.13 (grupo.conta.subconta).'] };
  }
  if (nome.length < 3) erros.push('Dê um nome à conta (mínimo 3 letras).');
  if (nome.length > 120) erros.push('Nome muito longo (máximo 120 caracteres).');
  if (grupoDe(codigo) === '9') erros.push('O grupo 9 é calculado (receita líquida, margem, resultado) — não recebe conta.');
  if (existentes.some((c) => c.codigo === codigo)) erros.push(`Já existe a conta ${codigo}.`);
  const pai = existentes.find((c) => c.codigo === paiDe(codigo));
  if (!pai) erros.push(`A conta pai ${paiDe(codigo)} não existe. Crie-a antes ou use outro código.`);
  else if (!pai.sintetica) erros.push(`A conta ${pai.codigo} (${pai.nome}) recebe lançamento; uma conta nova só pode ficar abaixo de uma conta que soma (sintética).`);
  else if (pai.ativa === false) erros.push(`A conta pai ${pai.codigo} está inativa.`);
  if (erros.length) return { erros };
  return { erros, classe: GRUPOS[grupoDe(codigo)]?.classe, natureza: pai!.natureza };
}

export type SituacaoVinculo = 'confirmada' | 'sugerida' | 'sem_vinculo';

export interface VinculoCategoria {
  contaCodigo: string;
  situacao: string;
  dependeDe?: string | null;
}

/**
 * Categoria (texto livre do título) -> conta. Sem vínculo, ou com vínculo para
 * conta que não existe/não recebe lançamento, vai para 6.2.99 como PENDÊNCIA.
 */
export function resolverCategoria(
  categoria: string | null | undefined,
  mapa: ReadonlyMap<string, VinculoCategoria>,
  lancavel: (codigo: string) => boolean,
): { conta: string; situacao: SituacaoVinculo; dependeDe: string | null } {
  const v = mapa.get(normalizarCategoria(categoria));
  if (!v || !lancavel(v.contaCodigo)) return { conta: CONTA_SEM_VINCULO, situacao: 'sem_vinculo', dependeDe: null };
  return {
    conta: v.contaCodigo,
    situacao: v.situacao === 'confirmada' ? 'confirmada' : 'sugerida',
    dependeDe: v.dependeDe || null,
  };
}

export interface Lancamento {
  conta: string;
  /** Valor positivo, na natureza da própria conta. */
  valor: number;
}

export interface LinhaLeitura {
  codigo: string;
  nome: string;
  nivel: number;
  classe: string;
  sintetica: boolean;
  naoClassificado: boolean;
  valor: number;
}

const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Soma os lançamentos nas contas e sobe o total pela árvore.
 *
 * Filha de natureza diferente do pai SUBTRAI: devolução (devedora) dentro da
 * receita (credora), depreciação acumulada (credora) dentro do imobilizado.
 */
export function somarNaArvore(contas: readonly ContaBase[], lancamentos: readonly Lancamento[]): LinhaLeitura[] {
  const porCodigo = new Map(contas.map((c) => [c.codigo, c]));
  const total = new Map<string, number>();
  for (const l of lancamentos) {
    const c = porCodigo.get(l.conta);
    if (!c || c.sintetica) continue; // protegido antes por resolverCategoria; aqui é só cinto de segurança
    total.set(c.codigo, (total.get(c.codigo) || 0) + l.valor);
  }
  const ordem = [...contas].sort((a, b) => compararCodigo(a.codigo, b.codigo));
  // De baixo para cima: do nível mais fundo ao grupo.
  for (const c of [...ordem].sort((a, b) => nivelDe(b.codigo) - nivelDe(a.codigo))) {
    const pai = porCodigo.get(paiDe(c.codigo) || '');
    if (!pai) continue;
    const v = total.get(c.codigo) || 0;
    if (!v) continue;
    total.set(pai.codigo, (total.get(pai.codigo) || 0) + (c.natureza === pai.natureza ? v : -v));
  }
  return ordem.map((c) => ({
    codigo: c.codigo,
    nome: c.nome,
    nivel: nivelDe(c.codigo),
    classe: c.classe,
    sintetica: !!c.sintetica,
    naoClassificado: !!c.naoClassificado,
    valor: r2(total.get(c.codigo) || 0),
  }));
}

export interface ResumoDre {
  receitaBruta: number;
  devolucoes: number;
  deducoes: number;
  receitaLiquida: number;
  custos: number;
  margemBruta: number;
  despesas: number;
  resultadoOperacional: number;
  resultadoFinanceiro: number;
  outras: number;
  resultadoAntesIr: number;
  /** Saídas que NÃO são despesa: compra de ativo e amortização de dívida. */
  ativo: number;
  passivo: number;
}

/** As linhas calculadas da DRE (grupo 9), a partir dos totais por conta. */
export function resumirDre(linhas: readonly LinhaLeitura[]): ResumoDre {
  const v = (codigo: string): number => linhas.find((l) => l.codigo === codigo)?.valor || 0;
  const devolucoes = v('3.9');
  // O grupo 3 já chega líquido das devoluções (3.9 é devedora dentro de 3).
  const receitaBruta = r2(v('3') + devolucoes);
  const deducoes = v('4');
  const receitaLiquida = r2(receitaBruta - devolucoes - deducoes);
  const custos = v('5');
  const margemBruta = r2(receitaLiquida - custos);
  const despesas = v('6');
  const resultadoOperacional = r2(margemBruta - despesas);
  // Grupo 7 é devedor: positivo = despesa financeira líquida. Na DRE entra invertido.
  const resultadoFinanceiro = r2(-v('7'));
  const outras = r2(-v('8'));
  return {
    receitaBruta,
    devolucoes,
    deducoes,
    receitaLiquida,
    custos,
    margemBruta,
    despesas,
    resultadoOperacional,
    resultadoFinanceiro,
    outras,
    resultadoAntesIr: r2(resultadoOperacional + resultadoFinanceiro + outras),
    ativo: v('1'),
    passivo: v('2'),
  };
}

/** A árvore padrão no formato de gravação (classe/natureza já vêm da semente). */
export function contasPadraoParaGravar(padrao: readonly ContaPadrao[]): ContaBase[] {
  return padrao.map((c) => ({ ...c, sintetica: !!c.sintetica, naoClassificado: !!c.naoClassificado, ativa: true }));
}
