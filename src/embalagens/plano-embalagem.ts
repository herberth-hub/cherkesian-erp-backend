/**
 * O PLANO DE EMBALAGEM de um pedido — quantas caixas/fardos, de que tamanho e
 * com que peso.
 *
 * É o que o comercial precisa ANTES de a mercadoria existir: avisar o cliente de
 * quantos volumes vão chegar e pedir cotação de frete à transportadora. Sai do
 * cadastro, não da bipagem: o peso de cada peça e a embalagem-padrão do produto
 * (caixa ou fardo + quantas peças cabem).
 *
 * Duas regras que não se negociam aqui:
 *
 *  1. NADA É PRESUMIDO. Produto sem peso ou sem embalagem não recebe um número
 *     "razoável": ele vira PENDÊNCIA, e o plano se declara incompleto. Uma
 *     cotação de frete com peso inventado sai errada duas vezes — na proposta
 *     ao cliente e na fatura da transportadora.
 *
 *  2. VOLUME É CONSOLIDADO. Cinco itens de 10 peças numa embalagem que leva 50
 *     ocupam UM volume, não cinco. Conta-se a ocupação (peças ÷ capacidade) por
 *     embalagem e arredonda-se para cima uma vez só — arredondar item a item
 *     inflava o número de volumes e, com ele, o frete cotado.
 *
 * Função pura: sem banco, sem relógio. Quem carrega os dados é o loader.
 */

export type TipoVolume = 'caixa' | 'fardo';

export interface ItemPlano {
  produtoId: number | null;
  descricao?: string | null;
  quantidade: number;
  grade?: Record<string, number> | null;
}

export interface ProdutoEmb {
  id: number;
  codigo?: string | null;
  descricao?: string | null;
  pesoUnitario: unknown;
  pesoPorTamanho: unknown;
  caixaId: number | null;
  pecasPorCaixa: number | null;
  fardoId: number | null;
  pecasPorFardo: number | null;
}

export interface EmbalagemPadrao {
  id: number;
  tipo: string;
  nome: string;
  pesoVazio: unknown;
  comprimento: number | null;
  largura: number | null;
  altura: number | null;
  capacidade: number | null;
}

export interface LinhaPlano {
  embalagemId: number;
  tipo: TipoVolume;
  nome: string;
  comprimento: number | null;
  largura: number | null;
  altura: number | null;
  /** "60 x 26 x 50" (cm) — null quando a embalagem não tem as três medidas. */
  dimensoes: string | null;
  volumes: number;
  pecas: number;
  pesoLiquido: number;
  pesoBruto: number;
  /** Média por volume (o último volume costuma ir mais vazio). */
  pesoBrutoPorVolume: number;
  cubagemM3: number | null;
}

export type FaltaPlano = 'produto' | 'peso' | 'embalagem';

export interface PendenciaPlano {
  produtoId: number | null;
  codigo: string | null;
  descricao: string;
  pecas: number;
  falta: FaltaPlano[];
}

export interface PlanoEmbalagem {
  pecas: number;
  pesoLiquido: number;
  pesoBruto: number;
  /** Volumes calculados (0 quando nenhum item tem embalagem definida). */
  volumes: number;
  cubagemM3: number | null;
  linhas: LinhaPlano[];
  pendencias: PendenciaPlano[];
  pecasSemPeso: number;
  pecasSemEmbalagem: number;
  /** Tudo o que a transportadora precisa está apurado: volumes, medidas e peso. */
  completo: boolean;
  preferencia: TipoVolume | null;
  /** Algum produto do pedido aceita caixa E fardo — dá para escolher. */
  podeEscolher: boolean;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const r3 = (n: number): number => Number(n.toFixed(3));

/** Capacidade (peças por volume) de um produto numa embalagem: o encaixe do
 *  produto; sem ele, a capacidade cadastrada na própria embalagem. */
function capacidade(pecasDoProduto: number | null, emb: EmbalagemPadrao | undefined): number {
  const p = num(pecasDoProduto);
  if (p > 0) return p;
  return num(emb?.capacidade);
}

interface Escolha { emb: EmbalagemPadrao; cap: number; tipo: TipoVolume }

/** As embalagens em que o produto pode ir (com capacidade conhecida). */
function opcoesDoProduto(prod: ProdutoEmb | null | undefined, embs: Map<number, EmbalagemPadrao>): Escolha[] {
  if (!prod) return [];
  const out: Escolha[] = [];
  const cx = prod.caixaId ? embs.get(prod.caixaId) : undefined;
  const capCx = capacidade(prod.pecasPorCaixa, cx);
  if (cx && capCx > 0) out.push({ emb: cx, cap: capCx, tipo: 'caixa' });
  const fd = prod.fardoId ? embs.get(prod.fardoId) : undefined;
  const capFd = capacidade(prod.pecasPorFardo, fd);
  if (fd && capFd > 0) out.push({ emb: fd, cap: capFd, tipo: 'fardo' });
  return out;
}

/** Produto está dentro da política de expedição? (peso + embalagem com capacidade) */
export function conformidadeDoProduto(prod: ProdutoEmb, embs: Map<number, EmbalagemPadrao>): FaltaPlano[] {
  const falta: FaltaPlano[] = [];
  const pt = (prod.pesoPorTamanho as Record<string, unknown> | null) ?? {};
  const temPeso = num(prod.pesoUnitario) > 0 || Object.values(pt).some((v) => num(v) > 0);
  if (!temPeso) falta.push('peso');
  if (!opcoesDoProduto(prod, embs).length) falta.push('embalagem');
  return falta;
}

export function planoDeEmbalagem(
  itens: ItemPlano[],
  produtos: ProdutoEmb[],
  embalagens: EmbalagemPadrao[],
  opts: { pesoEmbalagemUnit?: unknown; preferencia?: TipoVolume | null } = {},
): PlanoEmbalagem {
  const pmap = new Map(produtos.map((p) => [p.id, p]));
  const emap = new Map(embalagens.map((e) => [e.id, e]));
  const embUnit = num(opts.pesoEmbalagemUnit);
  const preferencia = opts.preferencia === 'caixa' || opts.preferencia === 'fardo' ? opts.preferencia : null;

  const acc = new Map<number, { esc: Escolha; ocupacao: number; pecas: number; liquido: number }>();
  const pend = new Map<string, PendenciaPlano>();
  let pecas = 0, pesoLiquido = 0, pecasSemPeso = 0, pecasSemEmbalagem = 0, podeEscolher = false;

  for (const it of itens) {
    const prod = it.produtoId ? pmap.get(it.produtoId) ?? null : null;
    const grade = it.grade && Object.keys(it.grade).length ? it.grade : null;
    const porTam: Record<string, number> = grade ?? { 'ÚNICO': num(it.quantidade) };
    const pt = (prod?.pesoPorTamanho as Record<string, unknown> | null) ?? {};
    const pUnit = num(prod?.pesoUnitario);

    let qtdItem = 0, liquidoItem = 0, semPesoItem = 0;
    for (const [t, q] of Object.entries(porTam)) {
      const qn = num(q);
      if (qn <= 0) continue;
      qtdItem += qn;
      const pw = num(pt[String(t).toUpperCase()] ?? pt[String(t)]) || pUnit;
      if (pw > 0) liquidoItem += pw * qn; else semPesoItem += qn;
    }
    if (qtdItem <= 0) continue;
    pecas += qtdItem;
    pesoLiquido += liquidoItem;
    pecasSemPeso += semPesoItem;

    const opcoes = opcoesDoProduto(prod, emap);
    if (opcoes.length > 1) podeEscolher = true;
    // Preferência do pedido; sem ela (ou sem aquela opção no produto), caixa primeiro.
    const esc = opcoes.find((o) => o.tipo === preferencia) ?? opcoes[0] ?? null;
    if (esc) {
      const a = acc.get(esc.emb.id) ?? { esc, ocupacao: 0, pecas: 0, liquido: 0 };
      a.ocupacao += qtdItem / esc.cap;
      a.pecas += qtdItem;
      a.liquido += liquidoItem;
      acc.set(esc.emb.id, a);
    } else {
      pecasSemEmbalagem += qtdItem;
    }

    const falta: FaltaPlano[] = [];
    if (!prod) falta.push('produto');
    else {
      if (semPesoItem > 0) falta.push('peso');
      if (!esc) falta.push('embalagem');
    }
    if (falta.length) {
      const chave = prod ? `p${prod.id}` : `t:${String(it.descricao ?? '').trim().toUpperCase()}`;
      const p = pend.get(chave) ?? {
        produtoId: prod?.id ?? null,
        codigo: prod?.codigo ?? null,
        descricao: String(prod?.descricao ?? it.descricao ?? 'Item sem produto do catálogo').trim() || 'Item sem produto do catálogo',
        pecas: 0,
        falta: [],
      };
      p.pecas += qtdItem;
      for (const f of falta) if (!p.falta.includes(f)) p.falta.push(f);
      pend.set(chave, p);
    }
  }

  const linhas: LinhaPlano[] = [];
  let volumes = 0, pesoEmbalagens = 0, cubagem = 0, cubagemConhecida = true;
  for (const a of acc.values()) {
    const e = a.esc.emb;
    const n = Math.max(1, Math.ceil(a.ocupacao - 1e-9));
    const vazio = num(e.pesoVazio) * n;
    const bruto = a.liquido + vazio + embUnit * a.pecas;
    const temDim = !!(e.comprimento && e.largura && e.altura);
    const m3 = temDim ? (Number(e.comprimento) * Number(e.largura) * Number(e.altura)) / 1e6 * n : null;
    if (m3 == null) cubagemConhecida = false; else cubagem += m3;
    volumes += n;
    pesoEmbalagens += vazio;
    linhas.push({
      embalagemId: e.id,
      tipo: a.esc.tipo,
      nome: e.nome,
      comprimento: e.comprimento ?? null,
      largura: e.largura ?? null,
      altura: e.altura ?? null,
      dimensoes: temDim ? `${e.comprimento} x ${e.largura} x ${e.altura}` : null,
      volumes: n,
      pecas: a.pecas,
      pesoLiquido: r3(a.liquido),
      pesoBruto: r3(bruto),
      pesoBrutoPorVolume: r3(bruto / n),
      cubagemM3: m3 == null ? null : r3(m3),
    });
  }
  linhas.sort((x, y) => y.volumes - x.volumes || x.nome.localeCompare(y.nome));

  const pesoBruto = pesoLiquido + pesoEmbalagens + embUnit * pecas;
  return {
    pecas,
    pesoLiquido: r3(pesoLiquido),
    pesoBruto: r3(pesoBruto),
    volumes,
    cubagemM3: linhas.length && cubagemConhecida ? r3(cubagem) : null,
    linhas,
    pendencias: [...pend.values()],
    pecasSemPeso,
    pecasSemEmbalagem,
    completo: pecas > 0 && pecasSemPeso === 0 && pecasSemEmbalagem === 0 && linhas.length > 0 && cubagemConhecida,
    preferencia,
    podeEscolher,
  };
}

const kg = (n: number): string => n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const m3 = (n: number): string => n.toLocaleString('pt-BR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const plural = (n: number, um: string, varios: string): string => `${n} ${n === 1 ? um : varios}`;

/** "3 fardos Fardo Canelinha (60 x 26 x 50 cm)" — a linha como se fala ao cliente. */
export function linhaEmTexto(l: LinhaPlano): string {
  const tipo = l.tipo === 'fardo' ? plural(l.volumes, 'fardo', 'fardos') : plural(l.volumes, 'caixa', 'caixas');
  return `${tipo} ${l.nome}${l.dimensoes ? ` (${l.dimensoes} cm)` : ''}`;
}

export interface PartesCotacao {
  pedido: string;
  remetente: { nome: string; cidadeUf: string | null; cep: string | null };
  destinatario: { nome: string; endereco: string | null; cidadeUf: string | null; cep: string | null };
  valorMercadoria: number;
  plano: PlanoEmbalagem;
}

/** A mensagem de cotação de frete (WhatsApp e corpo do e-mail). Texto puro. */
export function textoDaCotacao(c: PartesCotacao): string {
  // O Intl põe um espaço NÃO-quebrável entre 'R$' e o número; em texto puro
  // (WhatsApp, e-mail) ele vira '&nbsp;' ou um quadradinho em alguns aparelhos.
  const dinheiro = c.valorMercadoria.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\u00a0/g, ' ');
  const p = c.plano;
  const L: string[] = [];
  L.push(`COTAÇÃO DE FRETE — pedido ${c.pedido}`);
  L.push('');
  L.push(`Remetente: ${c.remetente.nome} — ${c.remetente.cidadeUf ?? 'cidade não informada'}${c.remetente.cep ? ` — CEP ${c.remetente.cep}` : ''}`);
  L.push(`Destinatário: ${c.destinatario.nome} — ${c.destinatario.cidadeUf ?? 'cidade não informada'}${c.destinatario.cep ? ` — CEP ${c.destinatario.cep}` : ''}`);
  if (c.destinatario.endereco) L.push(`Endereço de entrega: ${c.destinatario.endereco}`);
  L.push('');
  L.push(`Mercadoria: uniformes (confecção) — ${plural(p.pecas, 'peça', 'peças')}`);
  L.push(`Valor da mercadoria: ${dinheiro}`);
  L.push(`Volumes: ${p.volumes}`);
  for (const l of p.linhas) {
    L.push(`• ${linhaEmTexto(l)} — ${kg(l.pesoBrutoPorVolume)} kg cada (média), ${kg(l.pesoBruto)} kg no total`);
  }
  L.push(`Peso bruto total: ${kg(p.pesoBruto)} kg${p.cubagemM3 != null ? ` · Cubagem: ${m3(p.cubagemM3)} m³` : ''}`);
  L.push('');
  L.push('Por favor, informem o valor do frete e o prazo de entrega.');
  return L.join('\n');
}
