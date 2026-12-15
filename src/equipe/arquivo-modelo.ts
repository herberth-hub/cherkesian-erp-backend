import JSZip from 'jszip';

/**
 * "PRINT" DE UMA PÁGINA DO BOOK (PDF) OU DE UM SLIDE (PowerPoint) — para o
 * Eduardo gerar mockup a partir do arquivo que o cliente mandou (15/12/2026: o
 * book da BK com 25 fichas técnicas chegou em PDF e ele só sabia usar PNG/JPG).
 *
 * PDF: a página vira imagem pelo MuPDF (WASM, roda no Render sem instalar nada).
 * PowerPoint: não há como "desenhar" o slide sem o Office, então sai a MAIOR
 * imagem do slide (a foto/desenho da peça). Nos dois dá para recortar só o
 * pedaço da peça (porcentagens da página), que é o que o mockup precisa.
 */
export type TipoModelo = 'pdf' | 'pptx';

export interface Recorte { x: number; y: number; largura: number; altura: number } // em % da página

export interface Mupdf {
  Document: { openDocument(buf: Buffer | Uint8Array, mime: string): MuDoc };
  Matrix: { scale(sx: number, sy: number): unknown; identity: unknown };
  Pixmap: new (cs: unknown, bbox: number[], alpha: boolean) => MuPixmap;
  ColorSpace: { DeviceRGB: unknown };
  DrawDevice: new (m: unknown, p: MuPixmap) => { close(): void };
}
interface MuDoc { countPages(): number; loadPage(i: number): MuPage }
interface MuPage { getBounds(): number[]; run(dev: unknown, m: unknown): void }
interface MuPixmap { clear(v: number): void; asPNG(): Uint8Array; getWidth(): number; getHeight(): number }

/** O MuPDF é ESM; o servidor é CommonJS. `import()` de verdade (o TypeScript trocaria por require). */
export const carregadorMupdf = {
  carregar: (): Promise<Mupdf> => (new Function('m', 'return import(m)') as (m: string) => Promise<Mupdf>)('mupdf'),
};

const LADO_MAX = 2000; // px do lado maior do print (bom para o mockup, leve para o Telegram)

export function tipoModelo(nome: string, mime: string): TipoModelo | null {
  if (/pdf/i.test(mime) || /\.pdf$/i.test(nome)) return 'pdf';
  if (/presentationml|powerpoint/i.test(mime) || /\.pptx$/i.test(nome)) return 'pptx';
  return null;
}

/** Slides do .pptx em ordem: texto de cada um e as imagens (png/jpg) que ele usa. */
export async function slidesDoPptx(buf: Buffer): Promise<Array<{ numero: number; texto: string; imagens: Array<{ nome: string; mime: string; bytes: Buffer }> }>> {
  const zip = await JSZip.loadAsync(buf);
  const nomes = Object.keys(zip.files)
    .map((n) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(n))
    .filter((m): m is RegExpExecArray => !!m)
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  const slides = [];
  for (const [arq, num] of nomes) {
    const xml = await zip.file(arq)!.async('string');
    const texto = [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(' ').replace(/\s+/g, ' ').trim();
    const rels = await zip.file(`ppt/slides/_rels/slide${num}.xml.rels`)?.async('string') ?? '';
    const imagens = [];
    for (const m of rels.matchAll(/Target="([^"]+\.(png|jpe?g))"/gi)) {
      const caminho = ('ppt/slides/' + m[1]).split('/').reduce<string[]>((acc, p) => (p === '..' ? acc.slice(0, -1) : [...acc, p]), []).join('/');
      const f = zip.file(caminho);
      if (!f) continue;
      imagens.push({ nome: caminho.split('/').pop()!, mime: /png/i.test(m[2]) ? 'image/png' : 'image/jpeg', bytes: await f.async('nodebuffer') });
    }
    slides.push({ numero: Number(num), texto: texto.slice(0, 300), imagens });
  }
  return slides;
}

/** Quantas páginas/slides o arquivo tem (e, no PowerPoint, o texto de cada slide para achar a peça). */
export async function abrirModelo(buf: Buffer, tipo: TipoModelo): Promise<{ paginas: number; slides?: Array<{ slide: number; texto: string; imagens: number }> }> {
  if (tipo === 'pptx') {
    const s = await slidesDoPptx(buf);
    return { paginas: s.length, slides: s.map((x) => ({ slide: x.numero, texto: x.texto, imagens: x.imagens.length })) };
  }
  const mu = await carregadorMupdf.carregar();
  return { paginas: mu.Document.openDocument(buf, 'application/pdf').countPages() };
}

function validarRecorte(r?: Recorte | null): Recorte | null {
  if (!r) return null;
  const n = (v: unknown) => Math.max(0, Math.min(100, Number(v) || 0));
  const x = n(r.x), y = n(r.y);
  const largura = Math.min(n(r.largura), 100 - x), altura = Math.min(n(r.altura), 100 - y);
  return largura >= 3 && altura >= 3 ? { x, y, largura, altura } : null;
}

/** Desenha a página (já recortada) em PNG. */
function desenhar(mu: Mupdf, doc: MuDoc, indice: number, recorte: Recorte | null): Buffer {
  const pg = doc.loadPage(indice);
  const [x0, y0, x1, y1] = pg.getBounds();
  const w = x1 - x0, h = y1 - y0;
  const r = recorte ?? { x: 0, y: 0, largura: 100, altura: 100 };
  // Escala para o PEDAÇO recortado sair com LADO_MAX no lado maior.
  const esc = LADO_MAX / Math.max((w * r.largura) / 100, (h * r.altura) / 100);
  const bbox = [
    Math.round(((x0 + (w * r.x) / 100)) * esc), Math.round(((y0 + (h * r.y) / 100)) * esc),
    Math.round(((x0 + (w * (r.x + r.largura)) / 100)) * esc), Math.round(((y0 + (h * (r.y + r.altura)) / 100)) * esc),
  ];
  const pix = new mu.Pixmap(mu.ColorSpace.DeviceRGB, bbox, false);
  pix.clear(255);
  const dev = new mu.DrawDevice(mu.Matrix.scale(esc, esc), pix);
  pg.run(dev, mu.Matrix.identity);
  dev.close();
  return Buffer.from(pix.asPNG());
}

/** O "print": página do PDF ou maior imagem do slide, recortado se pedirem. PNG. */
export async function printModelo(buf: Buffer, tipo: TipoModelo, pagina: number, recorte?: Recorte | null): Promise<{ png: Buffer; paginas: number }> {
  const corte = validarRecorte(recorte);
  const mu = await carregadorMupdf.carregar();
  if (tipo === 'pdf') {
    const doc = mu.Document.openDocument(buf, 'application/pdf');
    const total = doc.countPages();
    if (!Number.isInteger(pagina) || pagina < 1 || pagina > total) throw new Error(`O PDF tem ${total} página(s); a ${pagina} não existe.`);
    return { png: desenhar(mu, doc, pagina - 1, corte), paginas: total };
  }
  const slides = await slidesDoPptx(buf);
  const s = slides[pagina - 1];
  if (!s) throw new Error(`O PowerPoint tem ${slides.length} slide(s); o ${pagina} não existe.`);
  if (!s.imagens.length) throw new Error(`O slide ${pagina} não tem foto/desenho em PNG/JPG (só texto ou forma desenhada no PowerPoint). Peça um print desse slide.`);
  const maior = s.imagens.reduce((a, b) => (b.bytes.length > a.bytes.length ? b : a));
  const doc = mu.Document.openDocument(maior.bytes, maior.mime);
  return { png: desenhar(mu, doc, 0, corte), paginas: slides.length };
}
