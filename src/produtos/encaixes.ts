/**
 * SUGESTÃO DE ENCAIXE (CAD / Audaces) gravada na ficha do produto.
 *
 * O encaixe é estudado uma vez no CAD: o tecido vem ramado (aberto) ou tubular,
 * numa largura; os tamanhos são combinados no mesmo risco (ex.: P com GG) e o
 * CAD devolve o % de aproveitamento. Sem isso registrado, cada corte recomeça
 * do zero — e escolher a largura errada é perda de tecido em todas as peças.
 *
 * A sugestão sai na OP (que vai para o corte), na OP do pedido e no plano de
 * corte, com a de MAIOR aproveitamento primeiro.
 */
export type TipoTecidoEncaixe = 'ramado' | 'tubular';

export type Encaixe = {
  tecido: TipoTecidoEncaixe;
  /** Largura útil do tecido, em metros (ex.: 1.75). */
  largura: number;
  /** Tamanhos combinados no mesmo risco (ex.: "P + GG"). */
  tamanhos: string;
  /** % de aproveitamento do tecido apontado pelo CAD (ex.: 82). */
  aproveitamento: number;
  /** Qual tecido/parte, quando a peça tem mais de um (ex.: "corpo", "gola"). */
  obs?: string;
};

const num = (v: unknown) => Number(String(v ?? '').replace(',', '.'));

/** Lê o JSON gravado e devolve só os encaixes válidos, do melhor aproveitamento para o pior. */
export function normalizarEncaixes(raw: unknown): Encaixe[] {
  if (!Array.isArray(raw)) return [];
  const out: Encaixe[] = [];
  for (const r of raw as Array<Record<string, unknown>>) {
    if (!r || typeof r !== 'object') continue;
    const tecido = String(r.tecido ?? '').toLowerCase() === 'tubular' ? 'tubular' : 'ramado';
    const largura = num(r.largura);
    const aproveitamento = num(r.aproveitamento);
    const tamanhos = String(r.tamanhos ?? '').trim();
    if (!(largura > 0) || !(aproveitamento > 0) || !tamanhos) continue;
    const obs = String(r.obs ?? '').trim();
    out.push({ tecido, largura, tamanhos, aproveitamento, ...(obs ? { obs } : {}) });
  }
  return out.sort((a, b) => b.aproveitamento - a.aproveitamento);
}

const br = (n: number, casas: number) => n.toFixed(casas).replace('.', ',');

/** Colunas da tabela impressa: Tecido · Largura · Encaixe · Aproveitamento · Obs. */
export function linhaEncaixe(e: Encaixe): [string, string, string, string, string] {
  return [
    e.tecido === 'tubular' ? 'Tubular' : 'Ramado',
    `${br(e.largura, Math.round(e.largura * 1000) % 10 ? 3 : 2)} m`,
    e.tamanhos,
    `${br(e.aproveitamento, Math.round(e.aproveitamento * 10) % 10 ? 1 : 0)}%`,
    e.obs || '—',
  ];
}
