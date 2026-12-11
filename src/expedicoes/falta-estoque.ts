/**
 * FALTA NO ESTOQUE — quanto de cada ordem aberta ainda não tem peça para bipar.
 *
 * A EXP-0215 (PV210) ficou dias "em conferência" com 90 de 300 peças: o pedido
 * foi mandado para a expedição sem os aventais pretos existirem. Na tela só se
 * via a barra parada, e quem expede achou que o pedido tinha sumido. Aqui cada
 * ordem ganha a conta: falta bipar X, há Y no estoque, faltam Z peças.
 *
 * O estoque é DISTRIBUÍDO entre as ordens, da mais antiga para a mais nova — duas
 * ordens esperando o mesmo produto não podem contar a mesma peça. Peça reservada
 * para OUTRO pedido não conta. Linha sem produto vinculado (texto livre) não dá
 * para verificar e fica fora da conta.
 */

/** Mesma regra da conferência: código numérico manda; sem código, a 1ª palavra da cor. */
export function corCombina(itemCor?: string | null, stockCor?: string | null): boolean {
  if (!itemCor) return true;
  const ic = String(itemCor).toUpperCase().replace(/\s+/g, ' ').trim();
  const sc = String(stockCor ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
  if (!sc) return false;
  const itok = (ic.match(/^\d+/) || [])[0];
  const stok = (sc.match(/^\d+/) || [])[0];
  if (stok) return itok ? itok === stok : sc.includes(ic.split(' ')[0]);
  const iw = ic.replace(/^\d+\s*/, '').replace(/\bLOTE.*$/, '').trim().split(' ').filter(Boolean);
  const sw = sc.replace(/^\d+\s*/, '').replace(/\bLOTE.*$/, '').trim().split(' ').filter(Boolean);
  return !!(iw[0] && sw[0] && iw[0] === sw[0]);
}

/** "G1 (FRISO VERMELHO)" → "G1" — igual à conferência. */
export function normTamanho(s?: string | null): string {
  return String(s ?? '').trim().toUpperCase().split(/[\s(]/)[0];
}

export type OrdemParaFalta = {
  id: number;
  pedidoId: number | null;
  enviadaEm: Date;
  /** Snapshot da expedição: o que ela tem de levar. */
  itens: Array<{ produtoId?: number | null; descricao?: string | null; cor?: string | null; quantidade?: number | null; grade?: Record<string, number> | null }>;
};

/** Grupo de etiquetas: (produto canônico, cor, tamanho, status, pedido, expedição) → quantidade. */
export type GrupoUnidades = {
  produtoId: number; cor: string | null; tamanho: string | null;
  status: string; pedidoId: number | null; expedicaoId: number | null; n: number;
};

export type LinhaFalta = { descricao: string; cor: string | null; tamanho: string | null; falta: number };
export type FaltaEstoque = {
  /** Peças que ainda faltam bipar nas linhas verificáveis. */
  faltaBipar: number;
  /** Delas, quantas NÃO têm peça no estoque para bipar. */
  pecas: number;
  linhas: LinhaFalta[];
  /** Há linha sem produto vinculado (não dá para conferir o estoque dela). */
  semVinculo: boolean;
};

const DISPONIVEL = new Set(['em_estoque', 'aguardando_endereco']);

/**
 * `canon` resolve produto equivalente → principal (etiqueta de um código, pedido de outro).
 * Devolve a falta por ordem (id → FaltaEstoque).
 */
export function calcularFaltas(
  ordens: OrdemParaFalta[],
  grupos: GrupoUnidades[],
  canon: (produtoId: number | null | undefined) => number | null,
): Map<number, FaltaEstoque> {
  // Bipado por expedição: etiquetas já baixadas nela (status despachado + expedicaoId).
  const bipadas = grupos.filter((g) => g.status === 'despachado' && g.expedicaoId != null).map((g) => ({ ...g, resta: g.n }));
  // Estoque livre: em estoque / aguardando endereço sem dono, ou reservado sem expedição — o
  // dono (pedido) é conferido por ordem.
  const livres = grupos
    .filter((g) => g.expedicaoId == null && (DISPONIVEL.has(g.status) || g.status === 'reservado'))
    .map((g) => ({ ...g, resta: g.n }));

  const out = new Map<number, FaltaEstoque>();
  const fila = [...ordens].sort((a, b) => new Date(a.enviadaEm).getTime() - new Date(b.enviadaEm).getTime() || a.id - b.id);
  for (const o of fila) {
    const r: FaltaEstoque = { faltaBipar: 0, pecas: 0, linhas: [], semVinculo: false };
    for (const it of o.itens ?? []) {
      const pid = canon(it.produtoId ?? null);
      if (pid == null) { r.semVinculo = true; continue; }
      const grade = it.grade && typeof it.grade === 'object' ? Object.entries(it.grade).filter(([, q]) => Number(q) > 0) : [];
      const partes: Array<[string | null, number]> = grade.length ? grade.map(([t, q]) => [t, Number(q)]) : [[null, Number(it.quantidade) || 0]];
      for (const [tam, qtd] of partes) {
        const casa = (g: GrupoUnidades) => g.produtoId === pid && corCombina(it.cor, g.cor) && (tam == null || normTamanho(g.tamanho) === normTamanho(tam));
        // 1) já bipado nesta ordem
        let precisa = qtd;
        for (const g of bipadas) {
          if (!precisa) break;
          if (g.expedicaoId !== o.id || !g.resta || !casa(g)) continue;
          const usa = Math.min(precisa, g.resta); g.resta -= usa; precisa -= usa;
        }
        if (!precisa) continue;
        r.faltaBipar += precisa;
        // 2) estoque: primeiro o reservado para ESTE pedido, depois o livre
        for (const passo of [1, 2]) {
          for (const g of livres) {
            if (!precisa) break;
            if (!g.resta || !casa(g)) continue;
            const meu = o.pedidoId != null && g.pedidoId === o.pedidoId;
            const livre = DISPONIVEL.has(g.status) && g.pedidoId == null;
            if (passo === 1 ? !meu : !livre) continue;
            const usa = Math.min(precisa, g.resta); g.resta -= usa; precisa -= usa;
          }
        }
        if (precisa > 0) {
          r.pecas += precisa;
          r.linhas.push({ descricao: String(it.descricao ?? ''), cor: it.cor ?? null, tamanho: tam, falta: precisa });
        }
      }
    }
    out.set(o.id, r);
  }
  return out;
}
