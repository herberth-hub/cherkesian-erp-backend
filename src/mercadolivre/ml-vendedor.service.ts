import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomInt } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { MercadoLivreService } from './mercadolivre.service';
import { buscarProdutos, normCod } from '../agente/busca-erp';

/**
 * A VENDEDORA DO MERCADO LIVRE (Marina, equipe virtual) — o que ela lê e faz na conta.
 *
 * Pedido do Herberth em 16/12/2026: um robô para vender online (Mercado Livre
 * primeiro; Shopee e TikTok Shop quando houver conta e app aprovado).
 *
 * - LÊ à vontade: reputação, anúncios, perguntas, vendas a despachar.
 * - O que aparece para o COMPRADOR (resposta de pergunta, preço, estoque, pausar
 *   anúncio) só sai com o "sim" do dono: a ferramenta prepara, posta o resumo com
 *   "CONFIRMAR ML <código>" e quem executa é a mensagem da PESSOA (equipe.service).
 */
export type AcaoMl =
  | { tipo: 'responder'; perguntaId: number; texto: string }
  | { tipo: 'anuncio'; itemId: string; preco?: number; estoque?: number; status?: 'active' | 'paused' };

type Preparada = { empresaId: number; acao: AcaoMl; resumo: string; expira: number };

export const ML_CONFIRMACAO_VALE_MS = 2 * 3600_000;

/** Regras do Mercado Livre que a resposta ao comprador não pode quebrar. */
export function problemaNaResposta(texto: string): string | null {
  const t = String(texto ?? '').trim();
  if (t.length < 2) return 'Resposta vazia.';
  if (t.length > 2000) return 'Resposta passa de 2000 caracteres (limite do Mercado Livre).';
  if (/https?:\/\/|www\.|\.com\b|\.com\.br\b/i.test(t)) return 'O Mercado Livre não aceita link na resposta.';
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(t)) return 'O Mercado Livre não aceita e-mail na resposta.';
  if (/\(?\b\d{2}\)?\s?9?\d{4}[-.\s]?\d{4}\b/.test(t)) return 'O Mercado Livre não aceita telefone ou contato na resposta.';
  if (/\b(whats?app|zap|telefone|ligar?|liga pra|instagram|insta\b|direto (?:na|com a) (?:nossa )?f[aá]brica|fora do mercado ?livre|nosso site)\b/i.test(t)) {
    return 'O Mercado Livre proíbe levar o comprador para fora da plataforma (WhatsApp, telefone, site, "direto na fábrica").';
  }
  return null;
}

@Injectable()
export class MlVendedorService {
  private readonly log = new Logger('MlVendedor');
  private readonly API = 'https://api.mercadolibre.com';
  /** código → ação preparada (2 h). Reinício do servidor perde: o robô prepara de novo. */
  private readonly preparadas = new Map<string, Preparada>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly ml: MercadoLivreService,
  ) {}

  // ===================== HTTP =====================

  private async vendedor(empresaId: number) {
    const c = await this.prisma.mercadoLivreConta.findUnique({ where: { empresaId } });
    if (!c?.accessToken || !c.mlUserId) throw new BadRequestException('A conta do Mercado Livre não está conectada (Integrações › Mercado Livre).');
    return { sellerId: c.mlUserId, nickname: c.nickname };
  }

  private async req(empresaId: number, path: string, init?: { method: string; body?: unknown }): Promise<any> {
    const token = await this.ml.tokenValido(empresaId);
    const res = await fetch(this.API + path, {
      method: init?.method ?? 'GET',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(init?.body ? { 'content-type': 'application/json' } : {}) },
      body: init?.body ? JSON.stringify(init.body) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const causa = Array.isArray(data?.cause) ? data.cause.map((c: any) => c?.message).filter(Boolean).join('; ') : '';
      this.log.warn(`ML ${init?.method ?? 'GET'} ${path.split('?')[0]} → ${res.status} ${data?.message ?? ''}`);
      throw new BadRequestException(`Mercado Livre recusou (${res.status}): ${causa || data?.message || data?.error || 'erro'}`);
    }
    return data;
  }

  /** Vários GETs com no máximo `n` ao mesmo tempo (a API limita rajadas). */
  private async emLotes<T, R>(lista: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
    const out: R[] = [];
    for (let i = 0; i < lista.length; i += n) out.push(...(await Promise.all(lista.slice(i, i + n).map(fn))));
    return out;
  }

  // ===================== LEITURA =====================

  /** Reputação + números do dia: o "como estamos" da conta. */
  async resumo(empresaId: number) {
    const { sellerId } = await this.vendedor(empresaId);
    const me = await this.req(empresaId, '/users/me');
    const rep = me?.seller_reputation ?? {};
    const m = rep.metrics ?? {};
    const pct = (x: any) => (typeof x?.rate === 'number' ? `${(x.rate * 100).toFixed(1).replace('.', ',')}%` : '—');
    const [ativos, pausados, perguntas, despachar] = await Promise.all([
      this.req(empresaId, `/users/${sellerId}/items/search?status=active&limit=1`).then((r) => r?.paging?.total ?? 0).catch(() => null),
      this.req(empresaId, `/users/${sellerId}/items/search?status=paused&limit=1`).then((r) => r?.paging?.total ?? 0).catch(() => null),
      this.req(empresaId, `/questions/search?seller_id=${sellerId}&status=UNANSWERED&api_version=4&limit=1`).then((r) => r?.total ?? 0).catch(() => null),
      this.aDespachar(empresaId).catch(() => null),
    ]);
    return {
      conta: me?.nickname,
      reputacao: {
        nivel: rep.level_id ?? 'sem nível',
        cor: String(rep.level_id ?? '').replace(/^\d_/, '').replace('light_green', 'verde-claro').replace('green', 'verde').replace('yellow', 'amarela').replace('orange', 'laranja').replace('red', 'vermelha') || '—',
        mercadoLider: rep.power_seller_status ?? null,
        vendasNoPeriodo: m.sales?.completed ?? null,
        periodo: m.sales?.period ?? null,
        despachoComAtraso: { taxa: pct(m.delayed_handling_time), vendas: m.delayed_handling_time?.value ?? 0 },
        reclamacoes: { taxa: pct(m.claims), vendas: m.claims?.value ?? 0 },
        cancelamentos: { taxa: pct(m.cancellations), vendas: m.cancellations?.value ?? 0 },
        avaliacoes: rep.transactions?.ratings ?? null,
      },
      anunciosAtivos: ativos,
      anunciosPausados: pausados,
      perguntasSemResposta: perguntas,
      vendasADespachar: despachar ? despachar.length : null,
      despacharAgora: despachar ?? [],
    };
  }

  /** Vendas pagas ainda não despachadas, com o prazo de postagem do ML (o que derruba a reputação). */
  async aDespachar(empresaId: number) {
    const { sellerId } = await this.vendedor(empresaId);
    const desde = new Date(Date.now() - 30 * 86400_000).toISOString();
    const r = await this.req(empresaId, `/orders/search?seller=${sellerId}&order.status=paid&order.date_created.from=${encodeURIComponent(desde)}&sort=date_desc&limit=50`);
    const orders: any[] = (r?.results ?? []).filter((o: any) => o.shipping?.id && !(o.tags ?? []).includes('delivered'));
    const comEnvio = await this.emLotes(orders, 5, async (o) => {
      const s = await this.req(empresaId, `/shipments/${o.shipping.id}`).catch(() => null);
      return { o, s };
    });
    const pendentes = comEnvio.filter(({ s }) => s && ['ready_to_ship', 'handling', 'pending'].includes(s.status));
    const refs = pendentes.map(({ o }) => `ML ${o.id}`);
    const noErp = new Map(
      (refs.length ? await this.prisma.pedido.findMany({ where: { empresaId, ordemCompraCliente: { in: refs } }, select: { numero: true, ordemCompraCliente: true } }) : [])
        .map((p) => [p.ordemCompraCliente, p.numero]),
    );
    return this.emLotes(pendentes, 5, async ({ o, s }) => {
      const sla = await this.req(empresaId, `/shipments/${s.id}/sla`).catch(() => null);
      return {
        vendaMl: String(o.id),
        data: o.date_created,
        comprador: o.buyer?.nickname ?? null,
        total: Number(o.total_amount) || 0,
        itens: (o.order_items ?? []).map((it: any) => `${it.quantity}× ${it.item?.title}${it.item?.seller_sku ? ` (SKU ${it.item.seller_sku})` : ''}`),
        envio: { status: s.status, etapa: s.substatus ?? null, logistica: s.logistic?.type ?? s.logistic_type ?? null },
        postarAte: sla?.expected_date ?? null,
        prazo: sla?.status ?? null, // on_time | delayed | early…
        pedidoErp: noErp.get(`ML ${o.id}`) ?? null,
      };
    });
  }

  /** Anúncios (ativos e pausados) com o produto do ERP e o estoque real (peças etiquetadas). */
  async anuncios(empresaId: number, busca?: string) {
    const { sellerId } = await this.vendedor(empresaId);
    const ids: string[] = [];
    for (const st of ['active', 'paused']) {
      const r = await this.req(empresaId, `/users/${sellerId}/items/search?status=${st}&limit=100`).catch(() => null);
      ids.push(...((r?.results ?? []) as string[]));
    }
    // O multiget (/items?ids=) foi descontinuado para este app em 16/12/2026: um a um, em lotes.
    const itens = (await this.emLotes(ids, 6, (id) => this.req(empresaId, `/items/${id}`).catch(() => null))).filter(Boolean) as any[];
    const produtos = await this.prisma.produto.findMany({
      where: { empresaId },
      select: { id: true, codigo: true, referencia: true, descricao: true, categoria: true, cor: true, marca: true, clienteGrupo: true, precoBase: true },
    });
    const porCodigo = new Map(produtos.flatMap((p) => [[normCod(p.codigo), p], ...(p.referencia ? [[normCod(p.referencia), p] as const] : [])]));
    const linhas = itens.map((b) => {
      const sku = b.seller_custom_field || (b.attributes ?? []).find((a: any) => a.id === 'SELLER_SKU')?.value_name || null;
      const exato = sku ? porCodigo.get(normCod(sku)) : undefined;
      const sug = exato ? null : buscarProdutos(produtos as never[], String(b.title ?? ''), 1)[0] as any;
      const p: any = exato ?? null;
      return {
        anuncio: b.id,
        titulo: b.title,
        status: b.status,
        preco: b.price,
        disponivelNoMl: b.available_quantity,
        vendidos: b.sold_quantity,
        sku,
        variacoes: (b.variations ?? []).length,
        tipo: b.listing_type_id,
        link: b.permalink,
        produtoErp: p ? { id: p.id, codigo: p.codigo, descricao: p.descricao, precoBase: Number(p.precoBase ?? 0) || null } : null,
        sugestaoErp: sug ? { id: sug.id, codigo: sug.codigo, descricao: sug.descricao, obs: 'parecido pelo título — confirmar antes de usar' } : null,
      };
    });
    const ligados = [...new Set(linhas.map((l) => l.produtoErp?.id).filter((x): x is number => !!x))];
    if (ligados.length) {
      const est = await this.prisma.unidadeEstoque.groupBy({
        by: ['produtoId', 'status'], where: { produtoId: { in: ligados }, status: { in: ['em_estoque', 'reservado'] } }, _count: { _all: true },
      });
      for (const l of linhas) {
        if (!l.produtoErp) continue;
        const de = (st: string) => est.find((e) => e.produtoId === l.produtoErp!.id && e.status === st)?._count._all ?? 0;
        (l as any).estoqueErp = { livre: de('em_estoque'), reservado: de('reservado'), obs: 'peças etiquetadas do produto inteiro (todas as cores/tamanhos)' };
      }
    }
    const b = String(busca ?? '').trim();
    const filtradas = b ? linhas.filter((l) => [l.anuncio, l.titulo, l.sku ?? ''].some((x) => String(x).toLowerCase().includes(b.toLowerCase()))) : linhas;
    return { total: filtradas.length, semSku: filtradas.filter((l) => !l.sku).length, anuncios: filtradas };
  }

  /** Perguntas sem resposta, com o anúncio de cada uma. */
  async perguntas(empresaId: number) {
    const { sellerId } = await this.vendedor(empresaId);
    const r = await this.req(empresaId, `/questions/search?seller_id=${sellerId}&status=UNANSWERED&api_version=4&limit=50&sort_fields=date_created&sort_types=ASC`);
    const qs: any[] = r?.questions ?? [];
    const titulos = new Map<string, string>();
    for (const id of [...new Set(qs.map((q) => String(q.item_id)))]) {
      const it = await this.req(empresaId, `/items/${id}`).catch(() => null);
      if (it) titulos.set(id, `${it.title} · R$ ${it.price} · ${it.available_quantity} disp.`);
    }
    return {
      total: r?.total ?? qs.length,
      perguntas: qs.map((q) => ({ perguntaId: q.id, data: q.date_created, anuncio: q.item_id, sobre: titulos.get(String(q.item_id)) ?? null, texto: q.text })),
    };
  }

  /** Venda paga → pedido no ERP (o fluxo da tela Integrações). Já importada: devolve o PV. */
  async importar(empresaId: number, vendaMl: string, vinculos?: Array<number | null>) {
    const id = String(vendaMl).replace(/\D/g, '');
    if (!id) throw new BadRequestException('Informe o número da venda do Mercado Livre.');
    const ja = await this.prisma.pedido.findFirst({ where: { empresaId, ordemCompraCliente: `ML ${id}` }, select: { numero: true } });
    if (ja) return { ok: true, jaImportada: true, numero: ja.numero };
    return this.ml.importarPedido(empresaId, id, vinculos);
  }

  // ===================== AÇÕES (só com confirmação) =====================

  private guardar(empresaId: number, acao: AcaoMl, resumo: string) {
    const agora = Date.now();
    for (const [k, v] of this.preparadas) if (v.expira < agora) this.preparadas.delete(k);
    let codigo = '';
    do codigo = String(randomInt(100000, 1000000)); while (this.preparadas.has(codigo));
    this.preparadas.set(codigo, { empresaId, acao, resumo, expira: agora + ML_CONFIRMACAO_VALE_MS });
    return { codigo, resumo, comoConfirmar: `Para publicar no Mercado Livre, o Herberth confirma: CONFIRMAR ML ${codigo} (vale 2 horas).` };
  }

  async prepararResposta(empresaId: number, perguntaId: number, texto: string) {
    const erro = problemaNaResposta(texto);
    if (erro) throw new BadRequestException(erro);
    const q = await this.req(empresaId, `/questions/${perguntaId}?api_version=4`);
    if (q?.status && q.status !== 'UNANSWERED') throw new BadRequestException(`Essa pergunta já está ${q.status === 'ANSWERED' ? 'respondida' : q.status}.`);
    const resumo = `💬 Resposta no Mercado Livre\nPergunta: "${String(q?.text ?? '').slice(0, 300)}"\nResposta: "${texto.trim()}"`;
    return this.guardar(empresaId, { tipo: 'responder', perguntaId, texto: texto.trim() }, resumo);
  }

  async prepararAnuncio(empresaId: number, itemId: string, mud: { preco?: number; estoque?: number; status?: 'active' | 'paused' }) {
    const id = String(itemId).toUpperCase().replace(/[^A-Z0-9]/g, '');
    const it = await this.req(empresaId, `/items/${id}`);
    const partes: string[] = [];
    if (mud.preco != null) {
      if (!(mud.preco > 0)) throw new BadRequestException('Preço inválido.');
      partes.push(`preço R$ ${it.price} → R$ ${mud.preco}`);
    }
    if (mud.estoque != null) {
      if (!Number.isInteger(mud.estoque) || mud.estoque < 0) throw new BadRequestException('Estoque inválido.');
      if ((it.variations ?? []).length) throw new BadRequestException('Anúncio com variações: o estoque é por variação, ajuste na tela do Mercado Livre.');
      partes.push(`estoque ${it.available_quantity} → ${mud.estoque}`);
    }
    if (mud.status) partes.push(mud.status === 'paused' ? 'PAUSAR o anúncio' : 'REATIVAR o anúncio');
    if (!partes.length) throw new BadRequestException('Diga o que mudar: preço, estoque ou pausar/reativar.');
    const resumo = `🏷️ Anúncio ${id} — ${it.title}\n${partes.join('\n')}`;
    return this.guardar(empresaId, { tipo: 'anuncio', itemId: id, ...mud }, resumo);
  }

  /** Executa a ação do código. Chamado só a partir da mensagem da PESSOA (dono). */
  async confirmar(empresaId: number, codigo: string): Promise<string> {
    const p = this.preparadas.get(codigo);
    if (!p || p.empresaId !== empresaId) return `Não achei o código ${codigo} do Mercado Livre (ou o servidor reiniciou). Peça para a Marina preparar de novo.`;
    if (p.expira < Date.now()) {
      this.preparadas.delete(codigo);
      return `O código ${codigo} venceu (2 horas). Peça para a Marina preparar de novo.`;
    }
    this.preparadas.delete(codigo);
    const a = p.acao;
    try {
      if (a.tipo === 'responder') {
        await this.req(empresaId, '/answers', { method: 'POST', body: { question_id: a.perguntaId, text: a.texto } });
        return `✅ Respondido no Mercado Livre:\n"${a.texto}"`;
      }
      const body: Record<string, unknown> = {};
      if (a.preco != null) body.price = a.preco;
      if (a.estoque != null) body.available_quantity = a.estoque;
      if (a.status) body.status = a.status;
      const r = await this.req(empresaId, `/items/${a.itemId}`, { method: 'PUT', body });
      return `✅ Anúncio ${a.itemId} atualizado: R$ ${r?.price ?? '—'} · ${r?.available_quantity ?? '—'} disp. · ${r?.status === 'paused' ? 'pausado' : r?.status === 'active' ? 'ativo' : r?.status ?? '—'}`;
    } catch (e) {
      return `❌ O Mercado Livre não aceitou: ${(e as Error).message}`;
    }
  }
}
