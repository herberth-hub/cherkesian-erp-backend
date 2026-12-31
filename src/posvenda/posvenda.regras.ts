/**
 * PÓS-VENDA — regras puras (sem banco, sem rede), para serem testáveis.
 *
 * 1. Quando o sistema considera que o cliente RECEBEU o pedido.
 * 2. O que é uma resposta válida da pesquisa.
 * 3. O que é uma avaliação CRÍTICA (precisa de retorno da casa).
 * 4. Indicadores: média por critério, NPS, taxa de resposta, funil de
 *    engajamento (enviado → e-mail aberto → abriu a pesquisa → respondeu) e o
 *    "onde melhorar" (critério com a menor média).
 */

export const CRITERIOS = ['notaAtendimento', 'notaQualidade', 'notaPrazo', 'notaPedido'] as const;
export type Criterio = (typeof CRITERIOS)[number];

export const ROTULO_CRITERIO: Record<Criterio, string> = {
  notaAtendimento: 'Atendimento',
  notaQualidade: 'Qualidade do produto',
  notaPrazo: 'Prazo de entrega',
  notaPedido: 'Pedido conforme o combinado',
};

// ---------------------------------------------------------------- 1. entrega

export interface ExpedicaoParaEntrega {
  conferenciaStatus?: string | null;
  dataSaida?: Date | null;
  canhotoEm?: Date | null;
}

export interface EntregaIdentificada {
  entregueEm: Date;
  origem: 'canhoto' | 'prazo';
}

const DIA = 86_400_000;

/**
 * O cliente recebeu?
 *  - CANHOTO anexado: é a prova de recebimento — vale na hora.
 *  - Sem canhoto (transportadora, por exemplo): despachada há N dias.
 *  - Não despachada: não recebeu, mesmo que alguém tenha anexado um canhoto por
 *    engano antes da saída.
 */
export function identificarEntrega(exp: ExpedicaoParaEntrega, agora: Date, diasAposSaida: number): EntregaIdentificada | null {
  if (exp.conferenciaStatus !== 'despachado') return null;
  if (exp.canhotoEm) return { entregueEm: exp.canhotoEm, origem: 'canhoto' };
  if (!exp.dataSaida) return null;
  const limite = new Date(exp.dataSaida.getTime() + Math.max(0, diasAposSaida) * DIA);
  return agora.getTime() >= limite.getTime() ? { entregueEm: limite, origem: 'prazo' } : null;
}

/** Pedido importado de marketplace: o contato com o comprador é pelo canal do marketplace, não por e-mail nosso. */
export function ehPedidoDeMarketplace(obs?: string | null): boolean {
  return /^\s*Importado d[oa] (Mercado Livre|Tray)\b/i.test(obs ?? '');
}

// --------------------------------------------------------------- 2. resposta

export interface RespostaPesquisa {
  notaAtendimento: number;
  notaQualidade: number;
  notaPrazo: number;
  notaPedido: number | null;
  recomenda: number | null;
  comentario: string | null;
  respondeuNome: string | null;
}

const inteiro = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
};

/**
 * Valida o que o cliente enviou. Atendimento, qualidade e prazo são obrigatórios
 * (1 a 5); "pedido conforme" e "recomendaria" são opcionais; texto livre opcional.
 */
export function validarResposta(body: unknown): { ok: true; dados: RespostaPesquisa } | { ok: false; erro: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const dados = {} as RespostaPesquisa;
  for (const c of ['notaAtendimento', 'notaQualidade', 'notaPrazo'] as const) {
    const n = inteiro(b[c]);
    if (n === null) return { ok: false, erro: `Falta a nota de "${ROTULO_CRITERIO[c]}".` };
    if (Number.isNaN(n) || n < 1 || n > 5) return { ok: false, erro: `A nota de "${ROTULO_CRITERIO[c]}" deve ser de 1 a 5.` };
    dados[c] = n;
  }
  const ped = inteiro(b['notaPedido']);
  if (ped !== null && (Number.isNaN(ped) || ped < 1 || ped > 5)) return { ok: false, erro: `A nota de "${ROTULO_CRITERIO.notaPedido}" deve ser de 1 a 5.` };
  dados.notaPedido = ped;
  const rec = inteiro(b['recomenda']);
  if (rec !== null && (Number.isNaN(rec) || rec < 0 || rec > 10)) return { ok: false, erro: 'A nota de recomendação deve ser de 0 a 10.' };
  dados.recomenda = rec;
  const txt = (v: unknown, max: number) => {
    const s = typeof v === 'string' ? v.trim() : '';
    return s ? s.slice(0, max) : null;
  };
  dados.comentario = txt(b['comentario'], 2000);
  dados.respondeuNome = txt(b['respondeuNome'], 120);
  return { ok: true, dados };
}

// ---------------------------------------------------------------- 3. crítica

export interface NotasPesquisa {
  notaAtendimento?: number | null;
  notaQualidade?: number | null;
  notaPrazo?: number | null;
  notaPedido?: number | null;
  recomenda?: number | null;
}

/** Critérios com nota 1 ou 2 — é o que o pós-venda precisa tratar com o cliente. */
export function criteriosCriticos(p: NotasPesquisa): string[] {
  const ruins: string[] = CRITERIOS.filter((c) => p[c] != null && (p[c] as number) <= 2).map((c) => ROTULO_CRITERIO[c]);
  if (p.recomenda != null && p.recomenda <= 6) ruins.push('Recomendação');
  return ruins;
}

export const ehCritica = (p: NotasPesquisa): boolean => criteriosCriticos(p).length > 0;

// ------------------------------------------------------------ 4. indicadores

export interface ResumoPosVenda {
  enviadas: number;
  /** Convites cujo e-mail foi aberto (pixel) OU cuja pesquisa foi aberta/respondida — quem abriu o link leu o convite. */
  abertas: number;
  /** Abriram a página da pesquisa (clicaram no link do e-mail ou do WhatsApp). */
  visitadas: number;
  respondidas: number;
  taxaAbertura: number | null; // % sobre enviadas
  taxaResposta: number | null; // %
  /** Índice de satisfação 0–100: média geral (1 a 5) levada para porcentagem. */
  satisfacaoPct: number | null;
  /** Quantas notas 1, 2, 3, 4 e 5 cada critério recebeu (posição 0 = nota 1). */
  distribuicao: Record<Criterio, number[]>;
  /** Critério com a MENOR média (empate: o primeiro da lista) — onde melhorar primeiro. */
  pontoFraco: Criterio | null;
  medias: Record<Criterio, number | null>;
  mediaGeral: number | null;
  nps: number | null; // -100 a 100
  promotores: number;
  neutros: number;
  detratores: number;
  criticas: number;
  criticasSemRetorno: number;
}

const media = (ns: number[]): number | null => (ns.length ? Math.round((ns.reduce((a, b) => a + b, 0) / ns.length) * 100) / 100 : null);

export interface PesquisaParaResumo extends NotasPesquisa {
  status: string;
  tratadaEm?: Date | null;
  abertoEm?: Date | null;
  visitadaEm?: Date | null;
}

const pct = (parte: number, total: number): number | null => (total ? Math.round((parte / total) * 1000) / 10 : null);

export function resumir(pesquisas: PesquisaParaResumo[]): ResumoPosVenda {
  const resp = pesquisas.filter((p) => p.status === 'respondida');
  const convidadas = pesquisas.filter((p) => p.status === 'enviada' || p.status === 'respondida');
  const enviadas = convidadas.length;
  const visitadas = convidadas.filter((p) => p.visitadaEm || p.status === 'respondida').length;
  const abertas = convidadas.filter((p) => p.abertoEm || p.visitadaEm || p.status === 'respondida').length;
  const medias = {} as Record<Criterio, number | null>;
  const distribuicao = {} as Record<Criterio, number[]>;
  const todas: number[] = [];
  let pontoFraco: Criterio | null = null;
  for (const c of CRITERIOS) {
    const ns = resp.map((p) => p[c]).filter((n): n is number => typeof n === 'number');
    medias[c] = media(ns);
    distribuicao[c] = [1, 2, 3, 4, 5].map((v) => ns.filter((n) => n === v).length);
    todas.push(...ns);
    const m = medias[c];
    if (m != null && (pontoFraco === null || m < (medias[pontoFraco] as number))) pontoFraco = c;
  }
  const mediaGeral = media(todas);
  const recs = resp.map((p) => p.recomenda).filter((n): n is number => typeof n === 'number');
  const promotores = recs.filter((n) => n >= 9).length;
  const detratores = recs.filter((n) => n <= 6).length;
  const criticas = resp.filter(ehCritica);
  return {
    enviadas,
    abertas,
    visitadas,
    respondidas: resp.length,
    taxaAbertura: pct(abertas, enviadas),
    taxaResposta: pct(resp.length, enviadas),
    // da média SEM arredondar, para o % não herdar o arredondamento da média
    satisfacaoPct: todas.length ? Math.round(((todas.reduce((x, y) => x + y, 0) / todas.length - 1) / 4) * 100) : null,
    distribuicao,
    pontoFraco,
    medias,
    mediaGeral,
    nps: recs.length ? Math.round(((promotores - detratores) / recs.length) * 100) : null,
    promotores,
    neutros: recs.length - promotores - detratores,
    detratores,
    criticas: criticas.length,
    criticasSemRetorno: criticas.filter((p) => !p.tratadaEm).length,
  };
}

// -------------------------------------------------------------------- e-mail

export function textoDoConvite(o: { contato?: string | null; empresa: string; pedido?: string | null; link: string }): { assunto: string; texto: string } {
  const ola = o.contato && o.contato.trim() ? `Olá, ${o.contato.trim().split(/\s+/)[0]}.` : 'Olá.';
  const ref = o.pedido ? `o pedido ${o.pedido}` : 'o seu pedido';
  return {
    assunto: `Como foi ${o.pedido ? 'o pedido ' + o.pedido : 'a sua entrega'}? — ${o.empresa}`,
    texto: [
      ola,
      '',
      `Identificamos que ${ref} foi entregue. Queremos saber como foi a sua experiência com a ${o.empresa}.`,
      '',
      'São 4 notas rápidas (atendimento, qualidade do produto, prazo de entrega e conferência do pedido) e um espaço livre para comentar. Leva menos de 1 minuto:',
      '',
      o.link,
      '',
      'Sua resposta chega direto à nossa diretoria e é usada para corrigir o que não foi bem.',
      '',
      'Obrigado,',
      o.empresa,
    ].join('\n'),
  };
}

const escHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Versão HTML do MESMO convite (o texto puro continua indo junto, para quem lê
 * sem HTML). Leva um botão para a pesquisa e, se `pixel` vier, a imagem 1×1 que
 * avisa o ERP quando o e-mail é aberto. Abertura por imagem é APROXIMADA: há
 * leitor que bloqueia imagens (não conta) e há o Apple Mail, que baixa a imagem
 * antes de a pessoa abrir (conta antes). O sinal firme é o clique no link.
 */
export function htmlDoConvite(o: { contato?: string | null; empresa: string; pedido?: string | null; link: string; pixel?: string | null }): string {
  const ola = o.contato && o.contato.trim() ? `Olá, ${escHtml(o.contato.trim().split(/\s+/)[0])}.` : 'Olá.';
  const ref = o.pedido ? `o pedido <b>${escHtml(o.pedido)}</b>` : 'o seu pedido';
  const emp = escHtml(o.empresa);
  const link = escHtml(o.link);
  return [
    '<!doctype html><html lang="pt-BR"><body style="margin:0;background:#f6f3ea;font-family:Arial,Helvetica,sans-serif;color:#1f1d17">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f6f3ea;padding:24px 12px"><tr><td align="center">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e6e0cf;border-radius:12px">',
    `<tr><td style="padding:24px 24px 8px;font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#b8912b;font-weight:bold">${emp}</td></tr>`,
    `<tr><td style="padding:0 24px;font-size:15px;line-height:1.5">`,
    `<p style="margin:8px 0">${ola}</p>`,
    `<p style="margin:8px 0">Identificamos que ${ref} foi entregue. Queremos saber como foi a sua experiência com a ${emp}.</p>`,
    '<p style="margin:8px 0">São 4 notas rápidas (atendimento, qualidade do produto, prazo de entrega e conferência do pedido) e um espaço livre para comentar. Leva menos de 1 minuto.</p>',
    '</td></tr>',
    `<tr><td align="center" style="padding:18px 24px"><a href="${link}" style="display:inline-block;background:#1f1d17;color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;padding:13px 28px;border-radius:8px">Avaliar a entrega</a></td></tr>`,
    `<tr><td style="padding:0 24px 8px;font-size:12px;color:#6f6a5a">Se o botão não abrir, copie este endereço: <a href="${link}" style="color:#6f6a5a">${link}</a></td></tr>`,
    `<tr><td style="padding:8px 24px 24px;font-size:14px;line-height:1.5"><p style="margin:8px 0">Sua resposta chega direto à nossa diretoria e é usada para corrigir o que não foi bem.</p><p style="margin:8px 0">Obrigado,<br>${emp}</p></td></tr>`,
    '</table></td></tr></table>',
    o.pixel ? `<img src="${escHtml(o.pixel)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0">` : '',
    '</body></html>',
  ].join('');
}
