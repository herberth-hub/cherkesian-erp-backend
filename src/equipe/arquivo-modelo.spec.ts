import JSZip from 'jszip';
import { abrirModelo, carregadorMupdf, printModelo, slidesDoPptx, tipoModelo } from './arquivo-modelo';

/**
 * Print do book (PDF) / PowerPoint para o mockup do Eduardo. O MuPDF é ESM e
 * não roda dentro do jest: aqui ele é FALSO e o teste confere o recorte pedido
 * (o desenho de verdade foi conferido à mão com PDF e PPTX reais).
 */
function mupdfFalso() {
  const chamadas: { mime?: string; bbox?: number[]; escala?: number[]; pagina?: number } = {};
  const fake = {
    Document: {
      openDocument: (_b: unknown, mime: string) => {
        chamadas.mime = mime;
        return {
          countPages: () => 3,
          loadPage: (i: number) => { chamadas.pagina = i; return { getBounds: () => [0, 0, 600, 800], run: () => undefined }; },
        };
      },
    },
    Matrix: { scale: (x: number, y: number) => { chamadas.escala = [x, y]; return 'm'; }, identity: 'i' },
    Pixmap: class { constructor(_c: unknown, bbox: number[]) { chamadas.bbox = bbox; } clear() {} asPNG() { return new Uint8Array([137, 80, 78, 71]); } getWidth() { return 1; } getHeight() { return 1; } },
    ColorSpace: { DeviceRGB: 'rgb' },
    DrawDevice: class { close() {} },
  };
  jest.spyOn(carregadorMupdf, 'carregar').mockResolvedValue(fake as never);
  return chamadas;
}

async function pptx() {
  const z = new JSZip();
  z.file('ppt/slides/slide1.xml', '<p:sld><a:t>Capa do book</a:t></p:sld>');
  z.file('ppt/slides/slide2.xml', '<p:sld><a:t>Polo</a:t><a:t>vermelha</a:t></p:sld>');
  z.file('ppt/slides/_rels/slide2.xml.rels', '<Relationships><Relationship Target="../media/image1.png"/><Relationship Target="../media/image2.jpeg"/><Relationship Target="../media/image3.emf"/></Relationships>');
  z.file('ppt/media/image1.png', Buffer.alloc(10, 1));
  z.file('ppt/media/image2.jpeg', Buffer.alloc(50, 2));
  return z.generateAsync({ type: 'nodebuffer' });
}

describe('print de PDF/PowerPoint para o mockup', () => {
  afterEach(() => jest.restoreAllMocks());

  it('reconhece PDF e PowerPoint pelo tipo ou pela extensão', () => {
    expect(tipoModelo('book.PDF', 'application/octet-stream')).toBe('pdf');
    expect(tipoModelo('x', 'application/vnd.openxmlformats-officedocument.presentationml.presentation')).toBe('pptx');
    expect(tipoModelo('foto.jpg', 'image/jpeg')).toBeNull();
  });

  it('PowerPoint: texto de cada slide e só imagens PNG/JPG (emf fica de fora)', async () => {
    const s = await slidesDoPptx(await pptx());
    expect(s.map((x) => [x.numero, x.texto, x.imagens.length])).toEqual([[1, 'Capa do book', 0], [2, 'Polo vermelha', 2]]);
    expect(await abrirModelo(await pptx(), 'pptx')).toMatchObject({ paginas: 2, slides: [{ slide: 1, imagens: 0 }, { slide: 2, texto: 'Polo vermelha', imagens: 2 }] });
  });

  it('PDF: desenha a página pedida só no pedaço do recorte, com 2000 px no lado maior', async () => {
    const c = mupdfFalso();
    const r = await printModelo(Buffer.from('%PDF'), 'pdf', 2, { x: 10, y: 50, largura: 50, altura: 25 });
    expect(r.paginas).toBe(3);
    expect(c.pagina).toBe(1);
    // pedaço = 300 × 200 pt → escala 2000/300
    const e = 2000 / 300;
    expect(c.escala).toEqual([e, e]);
    expect(c.bbox).toEqual([Math.round(60 * e), Math.round(400 * e), Math.round(360 * e), Math.round(600 * e)]);
    expect(r.png.subarray(0, 4)).toEqual(Buffer.from([137, 80, 78, 71]));
  });

  it('PDF: página que não existe e recorte inválido (vira página inteira)', async () => {
    const c = mupdfFalso();
    await expect(printModelo(Buffer.from('%PDF'), 'pdf', 9)).rejects.toThrow(/tem 3 página/);
    await printModelo(Buffer.from('%PDF'), 'pdf', 1, { x: 99, y: 0, largura: 50, altura: 50 });
    expect(c.bbox).toEqual([0, 0, 1500, 2000]);
  });

  it('PowerPoint: usa a MAIOR imagem do slide; slide sem imagem explica o que fazer', async () => {
    const c = mupdfFalso();
    await printModelo(await pptx(), 'pptx', 2);
    expect(c.mime).toBe('image/jpeg');
    await expect(printModelo(await pptx(), 'pptx', 1)).rejects.toThrow(/não tem foto\/desenho/);
  });
});
