/**
 * ETIQUETA DE COMPOSIÇÃO — a etiqueta costurada dentro da peça.
 *
 * É a etiqueta que fica com o cliente final e responde, anos depois, três
 * perguntas: de que é feita a peça, que tamanho é, e QUEM a fabricou. A
 * concorrência (Kaballah) imprime também o número da ordem de produção, e é
 * disso que nasce a rastreabilidade: com a OP na etiqueta, uma peça devolvida
 * volta até o corte, o tecido, o lote e a data.
 *
 * Aqui só tem função pura: montar o texto, montar o ZPL e dizer o que falta
 * para a etiqueta poder ser impressa. Quem lê o banco e grava é o service —
 * assim esta parte, que é a que vai ser ajustada contra a impressora de
 * verdade, é testável sem banco e sem impressora.
 *
 * SÍMBOLOS DE CONSERVAÇÃO (lavar/passar/alvejar): NÃO são impressos aqui.
 * ZPL não tem fonte com esses pictogramas; eles vêm pré-impressos na fita ou
 * precisam entrar como imagem monocromática (^GF). Enquanto a imagem não
 * existe, a etiqueta sai sem eles e `conferirEtiqueta` avisa — é melhor avisar
 * do que imprimir calado uma etiqueta incompleta.
 */

/** Dados do fabricante: saem da filial dona da OP. */
export type FabricanteEtiqueta = {
  nome: string;
  cnpj: string | null;
  telefone?: string | null;
  email?: string | null;
  site?: string | null;
};

export type DadosEtiquetaComposicao = {
  fabricante: FabricanteEtiqueta;
  /** Número da OP — o que torna a peça rastreável. */
  op: string;
  codigoProduto?: string | null;
  descricaoProduto?: string | null;
  composicao: string | null;
  tamanho: string;
  /** Quantas etiquetas imprimir desta linha. */
  quantidade: number;
  /** Data da impressão (entra no QR). */
  data: Date;
};

/** Uma linha da obrigação: o que a OP deve de um tamanho. */
export type PendenciaEtiqueta = {
  tamanho: string;
  devidas: number;
  impressas: number;
};

/** CNPJ em 00.000.000/0000-00; devolve como veio se não tiver 14 dígitos. */
export function formatarCnpj(cnpj: string | null | undefined): string {
  const d = String(cnpj ?? '').replace(/\D/g, '');
  if (d.length !== 14) return String(cnpj ?? '').trim();
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

/** Rótulo do tamanho na tela e na etiqueta. OP sem grade usa a chave vazia. */
export function rotuloTamanho(t: string): string {
  return String(t ?? '').trim() || 'ÚNICO';
}

/**
 * O que ainda falta imprimir, tamanho a tamanho.
 *
 * Nunca devolve número negativo: imprimir a mais (a etiqueta rasgou, a
 * impressora comeu três) é normal no chão de fábrica e não pode virar uma
 * pendência de "-3" que o sistema fica cobrando para sempre.
 */
export function faltamImprimir(linhas: PendenciaEtiqueta[]): Array<{ tamanho: string; faltam: number }> {
  return linhas
    .map((l) => ({ tamanho: l.tamanho, faltam: Math.max(0, Number(l.devidas) - Number(l.impressas)) }))
    .filter((x) => x.faltam > 0);
}

/** Total de etiquetas que ainda faltam na OP inteira. */
export function totalFaltante(linhas: PendenciaEtiqueta[]): number {
  return faltamImprimir(linhas).reduce((s, x) => s + x.faltam, 0);
}

/**
 * O recado que trava a conclusão da OP.
 *
 * Diz o número exato que falta por tamanho, porque "faltam etiquetas" manda a
 * pessoa procurar — e quem está fechando a ordem está com a peça na mão.
 */
export function recadoPendencia(op: string, linhas: PendenciaEtiqueta[]): string {
  const faltam = faltamImprimir(linhas);
  const total = faltam.reduce((s, x) => s + x.faltam, 0);
  const detalhe = faltam.map((x) => `${rotuloTamanho(x.tamanho)}: ${x.faltam}`).join(', ');
  return (
    `A ${op} ainda deve ${total} etiqueta(s) de composição (${detalhe}). ` +
    'A peça não pode ser etiquetada para o estoque sem a etiqueta de composição costurada. ' +
    'Imprima em Produção › Etiquetas de composição — ou feche sem etiqueta, informando o motivo.'
  );
}

/**
 * O que impede esta etiqueta de ser impressa corretamente.
 *
 * Lista em português, para a tela mostrar antes de alguém gastar fita com uma
 * etiqueta errada. Composição em branco é o caso comum: 121 dos 289 produtos
 * de produção não tinham o campo preenchido quando isto foi escrito.
 */
export function conferirEtiqueta(d: DadosEtiquetaComposicao): string[] {
  const p: string[] = [];
  if (!String(d.composicao ?? '').trim()) {
    p.push('composição do tecido não está cadastrada no produto — sem ela a etiqueta sai sem a informação obrigatória');
  }
  if (!String(d.fabricante.cnpj ?? '').replace(/\D/g, '')) {
    p.push('a filial da OP está sem CNPJ');
  }
  if (!String(d.fabricante.nome ?? '').trim()) p.push('a filial da OP está sem nome');
  if (!String(d.op ?? '').trim()) p.push('a OP está sem número');
  if (!Number.isInteger(d.quantidade) || d.quantidade < 1) p.push('quantidade de etiquetas inválida');
  return p;
}

// ===================== ZPL =====================

/** 203 dpi = 8 pontos por mm. Etiqueta de 40 x 60 mm. */
const DPMM = 8;
const LARGURA_MM = 40;
const ALTURA_MM = 60;
const LARGURA = LARGURA_MM * DPMM; // 320
const ALTURA = ALTURA_MM * DPMM;   // 480

/** Texto que entra no ZPL: `^` e `~` são comandos, não podem ir como dado. */
function zpl(v: string | number | null | undefined, max = 32): string {
  return String(v ?? '').replace(/[\^~]/g, ' ').trim().slice(0, max);
}

/**
 * Quebra um texto em linhas que caibam na largura da etiqueta.
 *
 * A composição é o campo que estoura: "50% POLIÉSTER / 50% ALGODÃO" não cabe
 * numa linha de 40 mm na fonte que a torna legível. Quebrar por PALAVRA, e não
 * por caractere, para não cortar "POLIÉS-TER" no meio.
 */
export function quebrarLinhas(texto: string, porLinha: number, maxLinhas: number): string[] {
  const palavras = String(texto ?? '').trim().split(/\s+/).filter(Boolean);
  const linhas: string[] = [];
  let atual = '';
  for (const p of palavras) {
    const tentativa = atual ? `${atual} ${p}` : p;
    if (tentativa.length <= porLinha) { atual = tentativa; continue; }
    if (atual) linhas.push(atual);
    atual = p.length > porLinha ? p.slice(0, porLinha) : p;
  }
  if (atual) linhas.push(atual);
  return linhas.slice(0, maxLinhas);
}

/**
 * O ZPL da etiqueta.
 *
 * `^PQ` no fim manda a impressora repetir a etiqueta a quantidade pedida — é
 * uma peça, uma etiqueta. Mandar N cópias pela impressora, e não gerar N
 * etiquetas no ZPL, mantém o arquivo pequeno e deixa a impressora fazer o que
 * ela faz melhor.
 */
/**
 * O conteúdo do QR da etiqueta. É o mesmo no ZPL (Zebra) e na página de
 * impressão pelo navegador (celular) — a peça tem de ser rastreável igual,
 * venha de qual impressora vier.
 */
export function conteudoQrComposicao(d: DadosEtiquetaComposicao): string {
  return JSON.stringify({
    op: zpl(d.op, 20),
    prod: zpl(d.codigoProduto, 20),
    tam: zpl(d.tamanho, 8),
    data: d.data.toISOString().slice(0, 10),
    v: '1',
  }).replace(/[\^~]/g, ' ');
}

export function montarZplComposicao(d: DadosEtiquetaComposicao, opcoes: { semQr?: boolean } = {}): string {
  const qr = conteudoQrComposicao(d);

  const comp = quebrarLinhas(String(d.composicao ?? '').toUpperCase(), 26, 2);
  const linhas: string[] = ['^XA', '^CI28', `^PW${LARGURA}`, `^LL${ALTURA}`];

  let y = 14;
  // Marca
  linhas.push('^CF0,40', `^FO0,${y}^FB${LARGURA},1,0,C,0^FD${zpl(d.fabricante.nome ? 'HC' : '')}^FS`);
  y += 46;
  linhas.push('^CF0,22', `^FO0,${y}^FB${LARGURA},2,0,C,0^FD${zpl(d.fabricante.nome, 40)}^FS`);
  y += 52;
  linhas.push('^CF0,18', `^FO0,${y}^FB${LARGURA},1,0,C,0^FDCNPJ: ${zpl(formatarCnpj(d.fabricante.cnpj), 22)}^FS`);
  y += 26;

  // Composição — a informação obrigatória.
  linhas.push('^CF0,20');
  for (const l of comp) { linhas.push(`^FO0,${y}^FB${LARGURA},1,0,C,0^FD${zpl(l, 30)}^FS`); y += 24; }
  if (!comp.length) { linhas.push(`^FO0,${y}^FB${LARGURA},1,0,C,0^FDCOMPOSICAO NAO CADASTRADA^FS`); y += 24; }
  y += 6;

  // Tamanho, em corpo grande: é o que a pessoa procura na peça.
  linhas.push('^CF0,20', `^FO0,${y}^FB${LARGURA},1,0,C,0^FDTAMANHO^FS`);
  y += 24;
  linhas.push('^CF0,46', `^FO0,${y}^FB${LARGURA},1,0,C,0^FD${zpl(rotuloTamanho(d.tamanho), 10)}^FS`);
  y += 54;

  linhas.push('^CF0,18', `^FO0,${y}^FB${LARGURA},1,0,C,0^FDFABRICADO NO BRASIL^FS`);
  y += 22;
  const contato = [d.fabricante.telefone, d.fabricante.site].filter(Boolean).map((x) => zpl(x, 30));
  for (const c of contato) { linhas.push(`^FO0,${y}^FB${LARGURA},1,0,C,0^FD${c}^FS`); y += 20; }

  // O QR e o número da OP, lado a lado, na base: é o par que rastreia a peça.
  // Com a etiqueta de LOTE logo atrás (o par), o QR mora nela; aqui fica só a OP.
  const yBase = Math.min(ALTURA - 96, Math.max(y + 6, ALTURA - 110));
  if (opcoes.semQr) {
    linhas.push('^CF0,24', `^FO0,${ALTURA - 40}^FB${LARGURA},1,0,C,0^FD${zpl(d.op, 16)}^FS`);
  } else {
    linhas.push(`^FO14,${yBase}^BQN,2,3^FDLA,${qr}^FS`);
    linhas.push('^CF0,24', `^FO110,${yBase + 24}^FD${zpl(d.op, 16)}^FS`);
  }

  linhas.push(`^PQ${Math.max(1, Math.trunc(d.quantidade))}`, '^XZ');
  return linhas.join('\n');
}

// ===================== ETIQUETA DE LOTE (o par da composição) =====================

/**
 * De onde veio a matéria-prima cortada: a ENTRADA do estoque (a nota de compra)
 * que o cortador indicou no apontamento do corte. Fica gravada na OP
 * (`OP.lotesMateriais`) como retrato — se a nota for corrigida depois, a peça
 * já costurada continua dizendo o que era verdade no dia do corte.
 */
export type LoteMaterialOp = {
  materialId: number;
  codigo: string;
  descricao: string;
  /** MovimentoMaterial (entrada) de onde o tecido saiu. */
  movimentoId: number;
  /** Como a entrada foi registrada: "NF 139104", "NF SEM NF · DOC 021512"… */
  documento: string;
  /** Fica gravado para o ERP (quem cortou sabe de quem comprou), mas NUNCA sai na etiqueta nem no rastreio. */
  fornecedor?: string | null;
  /** Data da entrada no estoque (AAAA-MM-DD). */
  data: string;
  /** Lote do tecido como vem na NF do fornecedor (campo "Lote" do item da nota de entrada). */
  lote?: string | null;
};

function dataBr(iso: string | Date): string {
  const s = typeof iso === 'string' ? iso.slice(0, 10) : iso.toISOString().slice(0, 10);
  const [a, m, d] = s.split('-');
  return a && m && d ? `${d}/${m}/${a}` : s;
}

/**
 * Linha do lote na etiqueta: só a NF e o lote do tecido dentro dela
 * ("NF 139104 · LOTE 4521"). Decisão do Herberth (28/12/2026): o nome do
 * fornecedor não sai — a etiqueta vai para o cliente.
 */
export function rotuloLote(l: LoteMaterialOp): string {
  return [l.documento, l.lote ? `LOTE ${l.lote}` : null].filter(Boolean).join(' · ');
}

/** As linhas de lote sem repetição (malha e gola da mesma NF viram uma linha só). */
export function rotulosLotes(lotes: LoteMaterialOp[]): string[] {
  return [...new Set(lotes.map(rotuloLote).filter(Boolean))];
}

/**
 * O que o QR da etiqueta de lote guarda. Com `url` (o normal): o endereço da
 * página pública de rastreio da peça — o celular abre a página com foto e dados,
 * que o cliente pode imprimir. Texto puro virava pesquisa no Google.
 * Sem `url` (teste/legado): o texto legível de antes.
 */
export function textoQrLote(d: DadosEtiquetaComposicao, lotes: LoteMaterialOp[], url?: string | null): string {
  if (url) return url;
  const linhas = [
    `${d.fabricante.nome ? 'HC' : ''} RASTREIO DA PECA`.trim(),
    `OP: ${d.op}`,
    d.codigoProduto ? `Produto: ${d.codigoProduto}` : '',
    `Tamanho: ${rotuloTamanho(d.tamanho)}`,
    ...(lotes.length
      ? lotes.map((l) => `Lote materia-prima: ${rotuloLote(l)}`)
      : ['Lote materia-prima: nao informado no corte']),
    `Etiqueta: ${dataBr(d.data)}`,
  ];
  return linhas.filter(Boolean).join('\n').replace(/[\^~]/g, ' ');
}

/** ZPL da etiqueta de lote (40 x 60 mm): OP, tamanho, QR grande e o lote em texto. */
export function montarZplLote(d: DadosEtiquetaComposicao, lotes: LoteMaterialOp[], url?: string | null): string {
  const qr = textoQrLote(d, lotes, url).replace(/\n/g, '\\0D\\0A');
  const l: string[] = ['^XA', '^CI28', `^PW${LARGURA}`, `^LL${ALTURA}`];
  let y = 14;
  l.push('^CF0,20', `^FO0,${y}^FB${LARGURA},1,0,C,0^FDRASTREIO^FS`); y += 26;
  l.push('^CF0,34', `^FO0,${y}^FB${LARGURA},1,0,C,0^FD${zpl(d.op, 16)}^FS`); y += 40;
  l.push('^CF0,22', `^FO0,${y}^FB${LARGURA},1,0,C,0^FDTAM ${zpl(rotuloTamanho(d.tamanho), 10)}^FS`); y += 30;
  l.push(`^FO46,${y}^BQN,2,4^FH\\^FDLA,${qr}^FS`); y += 240;
  l.push('^CF0,16');
  const txt = lotes.length ? rotulosLotes(lotes) : ['LOTE NAO INFORMADO'];
  for (const t of txt.slice(0, 3)) {
    for (const linha of quebrarLinhas(t, 30, 2)) { l.push(`^FO0,${y}^FB${LARGURA},1,0,C,0^FD${zpl(linha, 34)}^FS`); y += 19; }
  }
  l.push('^PQ1', '^XZ');
  return l.join('\n');
}

/**
 * O PAR por peça, intercalado: composição, lote, composição, lote… É assim que a
 * costureira pega — as duas juntas, uma atrás da outra. `^PQ` não serve aqui:
 * ele repetiria todas as composições e depois todos os lotes.
 */
export function montarZplPar(d: DadosEtiquetaComposicao, lotes: LoteMaterialOp[], url?: string | null): string {
  const n = Math.max(1, Math.trunc(Number(d.quantidade) || 1));
  const comp = montarZplComposicao({ ...d, quantidade: 1 }, { semQr: true });
  const lote = montarZplLote(d, lotes, url);
  return Array.from({ length: n }, () => `${comp}\n${lote}`).join('\n');
}
