import { Prisma } from '@prisma/client';
import {
  ExpBase,
  ItemPedidoBase,
  LinhaConferida,
  lerConferidoPorVolume,
  normTamanho,
  resolverItensDaExpedicao,
} from './itens-expedicao';

/**
 * O QUE VAI DENTRO DA REMESSA, COM A GRADE.
 *
 * A declaração de conteúdo é o papel que o cliente usa para CONTAR o que
 * chegou. Ela só mostrava a grade quando a expedição tinha o "retrato" dos
 * itens (expedição gerada pelo pedido). A expedição criada pelo formulário
 * manual — cliente + nº de peças, muitas vezes sem pedido — não tem retrato, e
 * o papel saía com "50 peça(s) em 1 volume(s). Os itens não foram detalhados".
 * Foi o caso da EXP-0213: as 50 etiquetas estavam bipadas na conferência
 * (41 P, 1 G2, 8 G3) e o documento não dizia nada disso.
 *
 * A grade sai, nesta ordem, de:
 *   1. o retrato da expedição (o mesmo que a NF fatura);
 *   2. sem retrato e com pedido: a regra da NF (`resolverItensDaExpedicao`) —
 *      pedido inteiro, ou o conferido casado com os itens do pedido;
 *   3. o que foi BIPADO nos volumes, do jeito que a etiqueta descreve;
 *   4. nada disso → 'nenhuma' (o documento avisa, não inventa).
 */

export type ItemRemessa = {
  produtoId: number | null;
  descricao: string;
  cor: string | null;
  /** Tamanho → quantidade. Item sem tamanho usa a chave 'ÚNICO'. */
  grade: Record<string, number>;
  quantidade: number;
};

export type VolumeRemessa = { numero: number; tipo: string | null; pecas: number; itens: ItemRemessa[] };

export type OrigemConteudo = 'retrato' | 'pedido' | 'conferido' | 'nenhuma';

export type ConteudoRemessa = {
  origem: OrigemConteudo;
  itens: ItemRemessa[];
  /** O que vai em cada caixa/fardo, quando a conferência montou os volumes. */
  volumes: VolumeRemessa[];
  /** Quantas caixas/fardos a conferência montou (0 = não montou volumes). */
  volumesMontados: number;
  total: number;
};

export const SEM_TAMANHO = 'ÚNICO';
const ESCADA = ['PP', 'P', 'M', 'G', 'GG', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8'];
const norm = (s: unknown) => String(s ?? '').trim().toUpperCase().replace(/\s+/g, ' ');

/**
 * Ordem de leitura dos tamanhos: a escada da casa (PP…G8), depois numéricos em
 * ordem crescente (36, 38, 40…), depois o que sobrar na ordem em que apareceu,
 * e 'ÚNICO' por último.
 */
export function ordenarTamanhos(presentes: Iterable<string>): string[] {
  const todos = [...new Set([...presentes].map((t) => norm(t)).filter(Boolean))];
  const daEscada = ESCADA.filter((t) => todos.includes(t));
  const resto = todos.filter((t) => !ESCADA.includes(t) && t !== SEM_TAMANHO);
  const numericos = resto.filter((t) => /^\d+([.,]\d+)?$/.test(t)).sort((a, b) => Number(a.replace(',', '.')) - Number(b.replace(',', '.')));
  const outros = resto.filter((t) => !numericos.includes(t));
  return [...daEscada, ...numericos, ...outros, ...(todos.includes(SEM_TAMANHO) ? [SEM_TAMANHO] : [])];
}

/** Junta as linhas bipadas (uma por tamanho) em itens com grade: produto · cor. */
export function agruparPorGrade(linhas: LinhaConferida[]): ItemRemessa[] {
  const acc = new Map<string, ItemRemessa>();
  for (const l of linhas) {
    const qtd = Math.floor(Number(l.qtd) || 0);
    if (qtd <= 0) continue;
    const k = `${l.produtoId ?? ''}|${norm(l.descricao)}|${norm(l.cor)}`;
    let it = acc.get(k);
    if (!it) {
      it = { produtoId: l.produtoId ?? null, descricao: String(l.descricao ?? '').trim() || '—', cor: l.cor ? String(l.cor).trim() : null, grade: {}, quantidade: 0 };
      acc.set(k, it);
    }
    const tam = normTamanho(l.tamanho) || SEM_TAMANHO;
    it.grade[tam] = (it.grade[tam] ?? 0) + qtd;
    it.quantidade += qtd;
  }
  return [...acc.values()];
}

type ItemComGrade = { produtoId?: number | null; descricao: string; cor?: string | null; quantidade: number; grade?: unknown };

/** Itens que já vêm com grade (retrato ou pedido) no formato da remessa. Não junta linhas: respeita a ordem do pedido. */
export function itensComGrade(itens: ItemComGrade[]): ItemRemessa[] {
  const saida: ItemRemessa[] = [];
  for (const i of itens) {
    const grade: Record<string, number> = {};
    const g = i.grade && typeof i.grade === 'object' ? (i.grade as Record<string, unknown>) : null;
    if (g && Object.keys(g).length) {
      for (const [t, q] of Object.entries(g)) {
        const n = Math.floor(Number(q) || 0);
        if (n > 0) { const tam = norm(t) || SEM_TAMANHO; grade[tam] = (grade[tam] ?? 0) + n; }
      }
    } else {
      const n = Math.floor(Number(i.quantidade) || 0);
      if (n > 0) grade[SEM_TAMANHO] = n;
    }
    const quantidade = Object.values(grade).reduce((s, n) => s + n, 0);
    if (quantidade > 0) saida.push({ produtoId: i.produtoId ?? null, descricao: i.descricao, cor: i.cor ?? null, grade, quantidade });
  }
  return saida;
}

/** Resolve o conteúdo da remessa. SÓ LÊ. */
export async function conteudoDaRemessa(
  db: Prisma.TransactionClient,
  exp: ExpBase,
  pedido: { numero: string; itens: ItemPedidoBase[] } | null,
): Promise<ConteudoRemessa> {
  const lidos = await lerConferidoPorVolume(db, exp);
  const volumes: VolumeRemessa[] = lidos
    .map((v) => ({ numero: v.numero, tipo: v.tipo, pecas: v.pecas, itens: agruparPorGrade(v.linhas) }))
    .filter((v) => v.itens.length > 0);
  const fecha = (origem: OrigemConteudo, itens: ItemRemessa[]): ConteudoRemessa =>
    ({ origem, itens, volumes, volumesMontados: lidos.length, total: itens.reduce((s, i) => s + i.quantidade, 0) });

  const retrato = Array.isArray(exp.itens) ? (exp.itens as ItemComGrade[]) : [];
  if (retrato.length) {
    const itens = itensComGrade(retrato);
    if (itens.length) return fecha('retrato', itens);
  }
  if (pedido) {
    const r = await resolverItensDaExpedicao(db, exp, pedido);
    if ((r.origem === 'pedido' || r.origem === 'conferido') && r.itens.length) {
      const itens = itensComGrade(r.itens);
      if (itens.length) return fecha(r.origem, itens);
    }
  }
  const bipado = agruparPorGrade(lidos.flatMap((v) => v.linhas));
  if (bipado.length) return fecha('conferido', bipado);
  return fecha('nenhuma', []);
}
