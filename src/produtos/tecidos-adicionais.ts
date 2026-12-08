/**
 * TECIDOS ADICIONAIS DO PRODUTO (secundário, terceiro, quarto…).
 *
 * A receita (Consumo) sempre aceitou vários materiais; a ficha do produto é que
 * só deixava informar o tecido principal. Uma jaqueta com forro, uma polo com
 * gola em outra malha ou uma peça com recorte de outra cor ficavam com o
 * segundo tecido fora da receita — a OP não reservava, a compra não enxergava
 * e o custo saía menor que o real.
 *
 * Aqui fica só a DECISÃO (o que criar, alterar e remover), sem banco, para ser
 * testável. Regras de segurança:
 *   - nada é apagado por omissão: só sai da receita a linha que a tela mandou
 *     remover, pelo id;
 *   - linha de outro produto nunca é tocada;
 *   - o mesmo tecido não entra duas vezes (somaria o consumo em dobro na OP).
 */

/** Linha da receita já gravada. */
export interface ConsumoExistente {
  id: number;
  materialId: number | null;
}

/** O que a tela manda para cada tecido adicional. */
export interface TecidoAdicionalEntrada {
  /** id da linha da receita, quando o tecido já estava gravado. */
  id?: number | null;
  materialId: number;
  /** Consumo padrão por peça. Pode vir vazio se houver consumo por tamanho. */
  quantidade?: number | null;
  unidade?: string | null;
  porTamanho?: Record<string, unknown> | null;
}

export interface LinhaTecido {
  materialId: number;
  quantidade: number;
  unidade: string;
  /** Sempre presente: {} limpa o consumo por tamanho. */
  porTamanho: Record<string, number>;
}

export interface PlanoTecidos {
  criar: LinhaTecido[];
  atualizar: Array<LinhaTecido & { id: number }>;
  remover: number[];
  /** Mensagens para o usuário. Com qualquer erro, nada deve ser gravado. */
  erros: string[];
}

const ORDINAIS = ['secundário', 'terceiro', 'quarto', 'quinto', 'sexto', 'sétimo', 'oitavo', 'nono', 'décimo'];

/** "Tecido secundário", "Tecido terceiro"… (posição 0 = secundário). */
export function rotuloTecido(posicao: number): string {
  return posicao < ORDINAIS.length ? `Tecido ${ORDINAIS[posicao]}` : `${posicao + 2}º tecido`;
}

/** Mantém só tamanhos com consumo > 0, com a chave em maiúsculas. */
export function limparPorTamanho(pt: Record<string, unknown> | null | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!pt || typeof pt !== 'object') return out;
  for (const [k, v] of Object.entries(pt)) {
    const chave = String(k ?? '').trim().toUpperCase();
    const n = Number(v);
    if (chave && Number.isFinite(n) && n > 0) out[chave] = Math.round(n * 10000) / 10000;
  }
  return out;
}

/**
 * Consumo padrão da linha. Quem preencheu só a grade por tamanho fica com o
 * MAIOR valor como padrão — é o que a OP usa para um tamanho fora da grade, e
 * errar para mais evita faltar tecido no corte.
 */
export function consumoPadrao(quantidade: unknown, porTamanho: Record<string, number>): number {
  const q = Number(quantidade);
  if (Number.isFinite(q) && q > 0) return Math.round(q * 10000) / 10000;
  const valores = Object.values(porTamanho);
  return valores.length ? Math.max(...valores) : 0;
}

export function planejarTecidosAdicionais(params: {
  /** Todas as linhas da receita do produto (tecidos e aviamentos). */
  existentes: ConsumoExistente[];
  /** Material do tecido principal como vai ficar depois de salvar (se houver). */
  principalMaterialId?: number | null;
  tecidos?: TecidoAdicionalEntrada[] | null;
  removidos?: number[] | null;
}): PlanoTecidos {
  const plano: PlanoTecidos = { criar: [], atualizar: [], remover: [], erros: [] };
  const porId = new Map(params.existentes.map((e) => [e.id, e]));
  const tecidos = params.tecidos ?? [];
  const idsNaTela = new Set(tecidos.map((t) => Number(t.id)).filter((n) => Number.isInteger(n) && n > 0));

  // Remoção: só linha DESTE produto, e nunca uma que a tela ainda está mostrando.
  for (const bruto of params.removidos ?? []) {
    const id = Number(bruto);
    if (porId.has(id) && !idsNaTela.has(id) && !plano.remover.includes(id)) plano.remover.push(id);
  }

  // Materiais que continuam ocupados por linhas que a tela NÃO está editando
  // (aviamentos, tecido principal, linhas de conjunto).
  const ocupados = new Map<number, number>(); // materialId → id da linha
  for (const e of params.existentes) {
    if (e.materialId == null || plano.remover.includes(e.id) || idsNaTela.has(e.id)) continue;
    ocupados.set(e.materialId, e.id);
  }
  const principal = Number(params.principalMaterialId) || null;
  const vistos = new Set<number>();

  tecidos.forEach((t, i) => {
    const rotulo = rotuloTecido(i);
    const materialId = Number(t.materialId);
    if (!Number.isInteger(materialId) || materialId <= 0) {
      plano.erros.push(`${rotulo}: escolha um tecido cadastrado em Materiais.`);
      return;
    }
    const id = Number(t.id) > 0 ? Number(t.id) : null;
    if (id != null && !porId.has(id)) {
      plano.erros.push(`${rotulo}: a linha da receita não pertence a este produto — reabra a ficha e tente de novo.`);
      return;
    }
    if (principal != null && materialId === principal) {
      plano.erros.push(`${rotulo}: é o mesmo tecido do principal. Some o consumo no tecido principal ou escolha outro.`);
      return;
    }
    if (vistos.has(materialId)) {
      plano.erros.push(`${rotulo}: este tecido já foi informado em outra linha. Some o consumo numa linha só.`);
      return;
    }
    // Colisão com uma linha que a tela não edita. Se a linha é nova, ou trocou de
    // material, cairia em cima de um item que já está na receita.
    const donoAtual = ocupados.get(materialId);
    const mudouDeMaterial = id != null && porId.get(id)?.materialId !== materialId;
    if (donoAtual != null && donoAtual !== id && (id == null || mudouDeMaterial)) {
      plano.erros.push(`${rotulo}: este material já está na receita do produto. Edite a linha existente em Receita em vez de repetir.`);
      return;
    }
    vistos.add(materialId);

    const porTamanho = limparPorTamanho(t.porTamanho);
    const quantidade = consumoPadrao(t.quantidade, porTamanho);
    if (!(quantidade > 0)) {
      plano.erros.push(`${rotulo}: informe o consumo por peça (ou o consumo por tamanho).`);
      return;
    }
    const linha: LinhaTecido = { materialId, quantidade, unidade: String(t.unidade || 'm').trim().slice(0, 8) || 'm', porTamanho };
    if (id != null) plano.atualizar.push({ id, ...linha });
    else plano.criar.push(linha);
  });

  return plano;
}
