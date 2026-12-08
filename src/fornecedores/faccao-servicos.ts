/**
 * SERVIÇOS DE FACÇÃO — tabela de preço por FACÇÃO × PRODUTO × SERVIÇO.
 *
 * Facção não vende produto, vende serviço: costura, corte, acabamento, bordado,
 * silk. O ERP só guardava UM número por produto (Produto.custoFaccao), sem
 * dizer quem cobra, nem pelo quê. Com a tabela dá para responder "quem costura
 * o PRD-JAL-0018 e por quanto", comparar facções e abrir o custo da peça por
 * serviço — que é o que a DRE vai precisar para separar a mão de obra de
 * terceiros por natureza.
 *
 * Aqui ficam só as regras, sem banco, para serem testáveis.
 */

/**
 * `faccao`    → entra no "custo de facção" da peça (Produto.custoFaccao).
 * `aplicacao` → entra nas "aplicações" da receita (bordado/silk por peça).
 * Os dois grupos já existiam separados no custo; a tabela respeita a divisão.
 */
export type GrupoCusto = 'faccao' | 'aplicacao';

export interface ServicoFaccaoDef {
  chave: string;
  rotulo: string;
  grupo: GrupoCusto;
}

/** Lista FECHADA: em campo livre vira "Costura", "costura externa" e "COSTURA" — e a soma por serviço deixa de fechar. */
export const SERVICOS_FACCAO: readonly ServicoFaccaoDef[] = [
  { chave: 'costura', rotulo: 'Costura', grupo: 'faccao' },
  { chave: 'corte', rotulo: 'Corte', grupo: 'faccao' },
  { chave: 'acabamento', rotulo: 'Dobra, acabamento e embalagem', grupo: 'faccao' },
  { chave: 'bordado', rotulo: 'Bordado', grupo: 'aplicacao' },
  { chave: 'silk', rotulo: 'Silk', grupo: 'aplicacao' },
] as const;

const semAcento = (s: unknown) => String(s ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();

export function servicoDef(chave: string | null | undefined): ServicoFaccaoDef | null {
  return SERVICOS_FACCAO.find((s) => s.chave === chave) ?? null;
}

/** Aceita a chave ou o rótulo, com ou sem acento/caixa. Fora da lista → null. */
export function normalizarServico(valor: unknown): string | null {
  const v = semAcento(valor);
  if (!v) return null;
  const direto = SERVICOS_FACCAO.find((s) => s.chave === v || semAcento(s.rotulo) === v);
  return direto ? direto.chave : null;
}

/**
 * Operação escrita à mão na OS de facção ("Costura Externa", "Estamparia/Bordado")
 * → serviço da tabela. Devolve null quando não dá para saber: melhor não sugerir
 * preço nenhum do que sugerir o do serviço errado.
 */
export function servicoDaOperacao(operacao: unknown): string | null {
  const v = semAcento(operacao);
  if (!v) return null;
  const bate = [
    { chave: 'costura', re: /costur/ },
    { chave: 'corte', re: /\bcorte\b|\bcortar\b/ },
    { chave: 'acabamento', re: /acabament|dobra|embala/ },
    { chave: 'bordado', re: /bordad/ },
    { chave: 'silk', re: /silk|serigraf|estampa/ },
  ].filter((b) => b.re.test(v));
  return bate.length === 1 ? bate[0].chave : null; // "Estamparia/Bordado" casa com dois → ambíguo
}

/** Fornecedor que presta serviço de facção: a marca do cadastro OU o tipo escrito. */
export function ehFaccao(f: { faccao?: boolean | null; tipo?: string | null } | null | undefined): boolean {
  if (!f) return false;
  if (f.faccao) return true;
  return /fac[cç][aã]o|oficina|bordad|silk|serigraf|estampar/i.test(String(f.tipo ?? ''));
}

/** Preço por peça: número positivo, até 2 casas, com teto contra erro de digitação. */
export function validarPreco(valor: unknown): { preco?: number; erro?: string } {
  const n = typeof valor === 'string' ? Number(valor.replace(',', '.')) : Number(valor);
  if (!Number.isFinite(n) || n <= 0) return { erro: 'Informe o preço do serviço por peça (maior que zero).' };
  if (n > 5000) return { erro: 'Preço por peça acima de R$ 5.000,00 — confira se não é o total da OS.' };
  return { preco: Math.round(n * 100) / 100 };
}

export interface LinhaServico {
  servico: string;
  preco: number;
  fornecedorId: number;
  fornecedorNome: string;
}

export interface ResumoServico {
  servico: string;
  rotulo: string;
  grupo: GrupoCusto;
  ofertas: Array<{ fornecedorId: number; fornecedorNome: string; preco: number }>;
  menor: number;
  maior: number;
}

export interface ResumoServicosProduto {
  servicos: ResumoServico[];
  /** Soma por grupo, do menor e do maior preço de cada serviço. Iguais quando só há uma facção por serviço. */
  faccao: { menor: number; maior: number } | null;
  aplicacao: { menor: number; maior: number } | null;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Abre os serviços de UM produto: por serviço, quem faz e por quanto.
 * Com duas facções no mesmo serviço não escolhe uma — mostra a faixa
 * (menor–maior); quem decide qual vale para o custo é quem cadastra.
 */
export function resumirServicosDoProduto(linhas: LinhaServico[]): ResumoServicosProduto {
  const servicos: ResumoServico[] = [];
  for (const def of SERVICOS_FACCAO) {
    const ofertas = linhas
      .filter((l) => l.servico === def.chave && l.preco > 0)
      .map((l) => ({ fornecedorId: l.fornecedorId, fornecedorNome: l.fornecedorNome, preco: r2(l.preco) }))
      .sort((a, b) => a.preco - b.preco || a.fornecedorNome.localeCompare(b.fornecedorNome));
    if (!ofertas.length) continue;
    servicos.push({ servico: def.chave, rotulo: def.rotulo, grupo: def.grupo, ofertas, menor: ofertas[0].preco, maior: ofertas[ofertas.length - 1].preco });
  }
  const soma = (grupo: GrupoCusto) => {
    const doGrupo = servicos.filter((s) => s.grupo === grupo);
    if (!doGrupo.length) return null;
    return { menor: r2(doGrupo.reduce((s, x) => s + x.menor, 0)), maior: r2(doGrupo.reduce((s, x) => s + x.maior, 0)) };
  };
  return { servicos, faccao: soma('faccao'), aplicacao: soma('aplicacao') };
}

/**
 * Compara o custo de facção LANÇADO no produto com a tabela de serviços.
 * Devolve o aviso para a ficha de custo, ou null quando bate (ou não há o que comparar).
 */
export function divergenciaCustoFaccao(custoFaccaoLancado: number, resumo: ResumoServicosProduto): string | null {
  const t = resumo.faccao;
  if (!t) return null;
  const brl = (n: number) => 'R$ ' + n.toFixed(2).replace('.', ',');
  const faixa = t.menor === t.maior ? brl(t.menor) : `${brl(t.menor)} a ${brl(t.maior)}`;
  const partes = resumo.servicos.filter((s) => s.grupo === 'faccao').map((s) => `${s.rotulo.toLowerCase()} ${s.menor === s.maior ? brl(s.menor) : brl(s.menor) + '–' + brl(s.maior)}`).join(' + ');
  const lancado = r2(custoFaccaoLancado || 0);
  if (!lancado) return `Facção não lançada no produto, mas a tabela de serviços das facções soma ${faixa} por peça (${partes}).`;
  if (lancado >= t.menor - 0.005 && lancado <= t.maior + 0.005) return null;
  return `Facção lançada no produto (${brl(lancado)}) difere da tabela de serviços das facções: ${faixa} por peça (${partes}).`;
}
