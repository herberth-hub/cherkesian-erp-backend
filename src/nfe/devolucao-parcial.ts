/**
 * Devolução de VENDA com retorno físico (parcial ou total).
 *
 * Nasceu da NF 1/002832 (Sanepav, dez/2026): 71 calças das 409 peças voltaram.
 * A anulação (nota inteira) não servia — aqui cada linha devolve só a quantidade
 * que voltou, com valores e tributos proporcionais, e a mesma nota pode receber
 * várias devoluções até esgotar o que foi vendido.
 */

type Item = Record<string, unknown>;

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const r4 = (v: number) => Math.round((v + Number.EPSILON) * 10000) / 10000;
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0)) || 0;

/** Mesma mercadoria pelo que a nota imprime: produto + descrição + preço. */
export function chaveLinha(it: Item): string {
  return `${String(it.codigo_produto ?? '')}|${String(it.descricao ?? '')}|${num(it.valor_unitario_comercial)}`;
}

export interface LinhaDisponivel {
  numeroItem: number;
  descricao: string;
  codigo: string;
  quantidade: number;
  valorUnit: number;
  jaDevolvido: number;
  disponivel: number;
}

/**
 * Quanto de cada linha da nota original ainda pode voltar. As devoluções
 * anteriores são casadas por mercadoria (chaveLinha) e abatidas na ordem das
 * linhas — as linhas iguais da nota original são intercambiáveis.
 */
export function linhasDisponiveis(itensOrig: Item[], devolucoesAnteriores: Item[][]): LinhaDisponivel[] {
  const devolvido = new Map<string, number>();
  for (const itens of devolucoesAnteriores) {
    for (const it of itens) {
      const k = chaveLinha(it);
      devolvido.set(k, (devolvido.get(k) ?? 0) + num(it.quantidade_comercial));
    }
  }
  return itensOrig.map((it, idx) => {
    const k = chaveLinha(it);
    const quantidade = num(it.quantidade_comercial);
    const resto = devolvido.get(k) ?? 0;
    const abate = Math.min(resto, quantidade);
    devolvido.set(k, resto - abate);
    return {
      numeroItem: idx + 1,
      descricao: String(it.descricao ?? ''),
      codigo: String(it.codigo_produto ?? ''),
      quantidade,
      valorUnit: num(it.valor_unitario_comercial),
      jaDevolvido: abate,
      disponivel: r4(quantidade - abate),
    };
  });
}

/** Trio base × alíquota = valor, recalculado depois de proporcionalizar. */
const TRIOS: Array<[string, string, string]> = [
  ['icms_base_calculo', 'icms_aliquota', 'icms_valor'],
  ['pis_base_calculo', 'pis_aliquota_porcentual', 'pis_valor'],
  ['cofins_base_calculo', 'cofins_aliquota_porcentual', 'cofins_valor'],
  ['ibs_cbs_base_calculo', 'cbs_aliquota', 'cbs_valor'],
  ['ibs_cbs_base_calculo', 'ibs_uf_aliquota', 'ibs_uf_valor'],
  ['ibs_cbs_base_calculo', 'ibs_mun_aliquota', 'ibs_mun_valor'],
];

/**
 * A linha da venda reduzida à quantidade devolvida: valores e bases na mesma
 * proporção; o imposto refeito como base × alíquota (a SEFAZ confere a conta).
 * Alíquotas, preço unitário, CST e códigos ficam como saíram na venda.
 */
export function escalarItem(it: Item, quantidade: number): Item {
  const qOrig = num(it.quantidade_comercial);
  if (!qOrig || quantidade === qOrig) return { ...it };
  const f = quantidade / qOrig;
  const out: Item = { ...it };
  for (const [k, v] of Object.entries(it)) {
    if (typeof v !== 'number') continue;
    if (/aliquota|unitario|origem|modalidade|reducao|numero_item|percentual|porcentual|margem/.test(k)) continue;
    if (k === 'quantidade_comercial') { out[k] = quantidade; continue; }
    if (k === 'quantidade_tributavel') { out[k] = r4(v * f); continue; }
    if (/valor|base_calculo/.test(k)) out[k] = r2(v * f);
  }
  for (const [base, aliq, valor] of TRIOS) {
    if (typeof out[base] === 'number' && typeof out[aliq] === 'number' && typeof out[valor] === 'number') {
      out[valor] = r2(num(out[base]) * num(out[aliq]) / 100);
    }
  }
  if (typeof out.ibs_valor_total === 'number') {
    out.ibs_valor_total = r2(num(out.ibs_uf_valor) + num(out.ibs_mun_valor));
  }
  return out;
}

/** Total da nota pelo que os itens somam (produto − desconto + frete/seguro/outras). */
export function totalItens(itens: Item[]): number {
  return r2(itens.reduce((s, it) =>
    s + num(it.valor_bruto) - num(it.valor_desconto) + num(it.valor_frete) + num(it.valor_seguro) + num(it.valor_outras_despesas), 0));
}

/**
 * Monta os itens da devolução a partir do pedido (numeroItem = posição na nota
 * original, 1..n). Recusa linha inexistente, quantidade inválida ou acima do
 * que ainda está disponível.
 */
export function montarItensDevolucao(
  itensOrig: Item[],
  disponiveis: LinhaDisponivel[],
  pedido: Array<{ numeroItem: number; quantidade: number }>,
): Item[] {
  const porLinha = new Map<number, number>();
  for (const p of pedido) {
    const n = Number(p.numeroItem);
    const q = Number(p.quantidade);
    if (!Number.isInteger(n) || n < 1 || n > itensOrig.length) throw new Error(`A nota original não tem o item ${p.numeroItem}.`);
    if (!Number.isFinite(q) || q < 0) throw new Error(`Quantidade inválida no item ${n}.`);
    porLinha.set(n, (porLinha.get(n) ?? 0) + q);
  }
  const itens: Item[] = [];
  for (const [n, q] of [...porLinha.entries()].sort((a, b) => a[0] - b[0])) {
    if (q === 0) continue;
    const d = disponiveis[n - 1];
    if (q > d.disponivel + 1e-9) {
      throw new Error(`Item ${n} (${d.descricao}): pediu ${q}, mas só ${d.disponivel} de ${d.quantidade} ainda podem voltar${d.jaDevolvido ? ` (${d.jaDevolvido} já devolvidas)` : ''}.`);
    }
    itens.push(escalarItem(itensOrig[n - 1], q));
  }
  if (!itens.length) throw new Error('Nenhuma quantidade a devolver.');
  return itens;
}
