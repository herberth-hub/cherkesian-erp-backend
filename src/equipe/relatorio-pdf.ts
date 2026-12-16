// eslint-disable-next-line @typescript-eslint/no-require-imports
const PDFDocument = require('pdfkit');

/**
 * Relatório em PDF que um agente da equipe monta e manda no chat ("manda o
 * relatório aqui em PDF"). O agente escreve o conteúdo (a partir do que ele
 * consultou no ERP); aqui só vira um A4 legível: título, seções de texto e
 * tabelas com cabeçalho repetido a cada página.
 */
export interface SecaoRelatorio {
  titulo?: string;
  texto?: string;
  tabela?: { colunas: string[]; linhas: Array<Array<string | number | null>> };
  /** PNG/JPG já resolvidos (mockup, foto do chat). Cada um ocupa a largura útil, sem distorcer. */
  imagens?: Array<{ png: Buffer; legenda?: string }>;
}

export interface Relatorio {
  titulo: string;
  subtitulo?: string;
  autor: string; // "Paty · PCP"
  secoes: SecaoRelatorio[];
}

/** Helvetica do PDF só tem Latin-1: tira emoji e símbolo que viraria lixo. */
export function latin1(s: unknown): string {
  return String(s ?? '')
    .replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/•/g, '-').replace(/…/g, '...').replace(/✓|✔|✅/g, 'OK')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '')
    .replace(/[ \t]+\n/g, '\n');
}

export function nomeArquivo(titulo: string): string {
  const base = latin1(titulo).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'relatorio';
  const d = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  return `${base}-${d}.pdf`;
}

export function relatorioPdf(r: Relatorio): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true, info: { Title: latin1(r.titulo), Author: 'HC Quality - ' + latin1(r.autor) } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const L = doc.page.margins.left;
    const W = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const fundo = () => doc.page.height - doc.page.margins.bottom - 18;
    const agora = new Date(Date.now() - 3 * 3600_000).toISOString();

    doc.font('Helvetica-Bold').fontSize(16).fillColor('#1a1a1a').text(latin1(r.titulo), L, doc.y, { width: W });
    if (r.subtitulo) doc.moveDown(0.2).font('Helvetica').fontSize(10.5).fillColor('#555').text(latin1(r.subtitulo), { width: W });
    doc.moveDown(0.2).font('Helvetica').fontSize(8.5).fillColor('#777')
      .text(`${latin1(r.autor)} - gerado em ${agora.slice(8, 10)}/${agora.slice(5, 7)}/${agora.slice(0, 4)} ${agora.slice(11, 16)}`, { width: W });
    doc.moveTo(L, doc.y + 4).lineTo(L + W, doc.y + 4).strokeColor('#c9a227').lineWidth(1.2).stroke();
    doc.moveDown(0.9);

    for (const s of r.secoes ?? []) {
      if (s.titulo) {
        if (doc.y > fundo() - 40) doc.addPage();
        doc.font('Helvetica-Bold').fontSize(12).fillColor('#1a1a1a').text(latin1(s.titulo), L, doc.y, { width: W });
        doc.moveDown(0.3);
      }
      if (s.texto) {
        doc.font('Helvetica').fontSize(10).fillColor('#222').text(latin1(s.texto), L, doc.y, { width: W, lineGap: 2 });
        doc.moveDown(0.5);
      }
      if (s.tabela && s.tabela.colunas?.length) tabela(doc, s.tabela, L, W, fundo);
      for (const im of s.imagens ?? []) imagem(doc, im, L, W, fundo);
      doc.moveDown(0.6);
    }

    const total = doc.bufferedPageRange().count;
    for (let i = 0; i < total; i++) {
      doc.switchToPage(i);
      const y = doc.page.height - doc.page.margins.bottom + 10;
      doc.font('Helvetica').fontSize(8).fillColor('#999')
        .text(`HC Quality - ${latin1(r.titulo)} - pagina ${i + 1} de ${total}`, L, y, { width: W, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}

type Doc = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Imagem proporcional, no máximo a largura útil e ~60% da altura da página; pula página se não couber. */
function imagem(doc: Doc, im: { png: Buffer; legenda?: string }, L: number, W: number, fundo: () => number) {
  let img: { width: number; height: number };
  try { img = doc.openImage(im.png); } catch { return; } // formato que o PDF não abre: ignora
  const maxH = (doc.page.height - doc.page.margins.top - doc.page.margins.bottom) * 0.6;
  const esc = Math.min(W / img.width, maxH / img.height, 1.5);
  const w = img.width * esc;
  const h = img.height * esc;
  if (doc.y + h + 20 > fundo()) doc.addPage();
  const y = doc.y;
  doc.image(img, L + (W - w) / 2, y, { width: w, height: h });
  doc.y = y + h + 4;
  doc.x = L;
  if (im.legenda) doc.font('Helvetica-Oblique').fontSize(9).fillColor('#555').text(latin1(im.legenda), L, doc.y, { width: W, align: 'center' });
  doc.moveDown(0.6);
}

function tabela(doc: Doc, t: NonNullable<SecaoRelatorio['tabela']>, L: number, W: number, fundo: () => number) {
  const cols = t.colunas.map(latin1);
  const linhas = (t.linhas ?? []).map((l) => cols.map((_, i) => latin1(l?.[i] ?? '')));
  // Largura pelo conteúdo (com teto), depois ajusta ao total da página.
  doc.font('Helvetica').fontSize(8.5);
  const pesos = cols.map((c, i) => Math.min(220, Math.max(doc.widthOfString(c) + 10, ...linhas.slice(0, 200).map((l) => doc.widthOfString(l[i]) + 10))));
  const soma = pesos.reduce((a, b) => a + b, 0) || 1;
  const larg = pesos.map((p) => (p / soma) * W);
  const numerico = cols.map((_, i) => linhas.length > 0 && linhas.every((l) => !l[i] || /^[-R$\s]*[\d.,]+%?$/.test(l[i].trim())));

  const altura = (vals: string[], bold: boolean) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
    return Math.max(...vals.map((v, i) => doc.heightOfString(v || ' ', { width: larg[i] - 6 }))) + 6;
  };
  const linha = (vals: string[], bold: boolean, fundoCor?: string) => {
    const h = altura(vals, bold);
    const y = doc.y;
    if (fundoCor) doc.rect(L, y, W, h).fill(fundoCor);
    let x = L;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).fillColor('#1a1a1a');
    vals.forEach((v, i) => {
      doc.text(v, x + 3, y + 3, { width: larg[i] - 6, align: numerico[i] && !bold ? 'right' : 'left' });
      x += larg[i];
    });
    doc.moveTo(L, y + h).lineTo(L + W, y + h).strokeColor('#e3e3e3').lineWidth(0.5).stroke();
    doc.x = L;
    doc.y = y + h;
  };
  const cabecalho = () => linha(cols, true, '#f3ead0');

  if (doc.y + altura(cols, true) + 20 > fundo()) doc.addPage();
  cabecalho();
  linhas.forEach((l, k) => {
    if (doc.y + altura(l, false) > fundo()) { doc.addPage(); cabecalho(); }
    linha(l, false, k % 2 ? '#fafafa' : undefined);
  });
  if (!linhas.length) doc.font('Helvetica-Oblique').fontSize(9).fillColor('#777').text('(sem linhas)', L, doc.y + 3);
}
