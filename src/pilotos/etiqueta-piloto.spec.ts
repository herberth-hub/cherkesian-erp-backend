/**
 * ETIQUETA 100x50 DA PEÇA-PILOTO.
 *
 * Ela vai colada na embalagem que sai para o cliente. Quem recebe tem outras
 * amostras na mesa — de outros fornecedores e de outras tentativas da mesma
 * peça —, então o que está aqui tem de identificar a peça sem abrir sistema.
 *
 * O que estes testes seguram: que a peça é nomeada mesmo sem produto cadastrado
 * (piloto avulso), que o tecido da AMOSTRA vence o tecido padrão do produto, e
 * que nada do texto cai por cima do código de barras ou do QR.
 */
import { PilotosService } from './pilotos.service';
import { ArquivosService } from '../arquivos/arquivos.service';

type Piloto = Record<string, unknown>;

function servico(piloto: Piloto, extras: { produto?: Piloto | null; cliente?: Piloto | null; pedido?: Piloto | null } = {}) {
  const prisma = {
    piloto: { findUnique: () => Promise.resolve({ empresaId: 1, pedido: null, ...piloto }) },
    produto: { findUnique: () => Promise.resolve(extras.produto ?? null) },
    cliente: { findUnique: () => Promise.resolve(extras.cliente ?? null) },
    pedido: { findUnique: () => Promise.resolve(extras.pedido ?? null) },
  };
  return new PilotosService(prisma as never, new ArquivosService());
}

const BASE = {
  id: 211, codigo: 'PIL-0208', empresaId: 1, clienteId: null, produtoId: null, pedidoId: null,
  clienteNome: 'GRSA - NON FOODS', modelagem: 'AVENTAL CURTO (ACIMA DO JOELHO) 70 x 50 cm',
  artigo: null, marca: null, cor: 'VERDE MUSGO', setor: 'COZINHA / SALÃO',
  tentativa: 1, status: 'em_desenvolvimento', briefingProduto: 'ACESSÓRIOS',
  solicitacao: new Date('2026-11-10T12:00:00Z'), envio: null, prazoRetorno: null,
};

describe('dados da etiqueta', () => {
  it('piloto avulso (sem produto) é nomeado pela modelagem, não por um travessão', async () => {
    const { dados } = await servico(BASE).etiqueta(211, 1);
    expect(dados.produto).toBe('AVENTAL CURTO (ACIMA DO JOELHO) 70 x 50 cm');
    expect(dados.cliente).toBe('GRSA - NON FOODS');
  });

  /**
   * Esta etiqueta é lida pelo CLIENTE. Dizer de qual fábrica vem o pano é
   * entregar o caminho para ele comprar direto; dizer "3ª tentativa" é contar
   * quantas vezes a peça voltou. As duas coisas continuam no sistema — só não
   * saem impressas.
   */
  describe('o que a etiqueta NÃO conta ao cliente', () => {
    const comMarca = { ...BASE, tentativa: 3, artigo: 'UNILEVE 2x1 - 100% ALGODÃO', marca: 'SANTANENSE' };

    it('os dados da etiqueta nem carregam a marca', async () => {
      const { dados } = await servico(comMarca).etiqueta(211, 1);
      expect(dados.artigo).toBe('UNILEVE 2x1 - 100% ALGODÃO');
      expect((dados as Record<string, unknown>).marca).toBeUndefined();
    });

    it('a marca não aparece em lugar nenhum do ZPL', async () => {
      const { zpl } = await servico(comMarca).etiqueta(211, 1);
      expect(zpl).toContain('UNILEVE 2x1 - 100% ALGODAO'.replace('ALGODAO', 'ALGODÃO').slice(0, 20));
      expect(zpl).not.toMatch(/SANTANENSE/i);
    });

    it('a tentativa saiu da etiqueta — mas continua no cadastro', async () => {
      const svc = servico(comMarca);
      const { zpl, dados } = await svc.etiqueta(211, 1);
      expect(zpl).not.toMatch(/TENTATIVA/i);
      expect(dados.tentativa).toBe(3); // segue disponível para a ficha e o histórico
    });
  });

  it('o tecido da AMOSTRA vence o tecido padrão do produto', async () => {
    // A piloto existe justamente para testar um tecido diferente do de catálogo.
    const svc = servico(
      { ...BASE, produtoId: 9, artigo: 'UNILEVE 2x1 - 100% ALGODÃO', marca: 'SANTANENSE' },
      { produto: { codigo: 'PRD-CAL-0027', descricao: 'CALÇA VERDE MUSGO', tecido: 'BRIM MISTO', composicao: '67/33', grade: 'PP, P, M' } },
    );
    const { dados } = await svc.etiqueta(211, 1);
    expect(dados.artigo).toBe('UNILEVE 2x1 - 100% ALGODÃO');
    expect(dados.produto).toBe('CALÇA VERDE MUSGO'); // com produto, quem nomeia é ele
  });

  /**
   * A etiqueta tirava o PRIMEIRO tamanho da grade do produto: uma piloto cortada
   * em M saía com "Tam: PP" na caixa que o cliente abre. A grade diz em quais
   * tamanhos a peça é vendida, não em qual a amostra foi feita — isso está no
   * briefing.
   */
  describe('tamanho da amostra', () => {
    const produto = { codigo: 'PRD-CAM-0189', descricao: 'CAMISETA SEGUNDA PELE', tecido: 'MALHA', composicao: '87/13', grade: 'PP, P, M, G, GG, XG, EXG' };
    const briefing = (c18: string, c19: string) => ({ secoes: [{ sec: 'Comercial', campos: [{ id: 'COM-018', valor: c18 }, { id: 'COM-019', valor: c19 }] }] });

    it('sem briefing não há palpite: a etiqueta sai sem tamanho, não com o primeiro da grade', async () => {
      const { dados, zpl } = await servico({ ...BASE, produtoId: 9 }, { produto }).etiqueta(211, 1);
      expect(dados.tamanho).toBe('—');
      expect(zpl).not.toMatch(/Tam:/);
    });

    it('vem dos "Tamanhos da piloto" do briefing, compactado para caber na linha', async () => {
      const { dados, zpl } = await servico({ ...BASE, produtoId: 9, briefing: briefing('M (base) + P + G + GG', 'M') }, { produto }).etiqueta(211, 1);
      expect(dados.tamanho).toBe('M+P+G+GG');
      expect(zpl).toContain('Tam: M+P+G+GG');
    });

    it('na falta deles, vale o tamanho base da modelagem', async () => {
      const { dados } = await servico({ ...BASE, produtoId: 9, briefing: briefing('', 'G') }, { produto }).etiqueta(211, 1);
      expect(dados.tamanho).toBe('G');
    });

    it('briefing aberto mas sem tamanho preenchido continua sem palpite', async () => {
      const { dados } = await servico({ ...BASE, produtoId: 9, briefing: briefing('', '') }, { produto }).etiqueta(211, 1);
      expect(dados.tamanho).toBe('—');
    });
  });

  it('cliente vem do pedido quando o piloto nasceu de um', async () => {
    const svc = servico(
      { ...BASE, clienteNome: null, pedidoId: 7 },
      { pedido: { numero: 'PV210', cliente: { nome: 'CONSIGAZ' } } },
    );
    const { dados } = await svc.etiqueta(211, 1);
    expect(dados.cliente).toBe('CONSIGAZ');
    expect(dados.pedido).toBe('PV210');
  });

  it('data em branco vira travessão, não "Invalid Date"', async () => {
    const { dados } = await servico(BASE).etiqueta(211, 1);
    expect(dados.envio).toBe('—');
    expect(dados.prazoRetorno).toBe('—');
    expect(dados.solicitacao).toMatch(/^\d{2}\/\d{2}\/2026$/);
  });

  it('piloto de outra empresa não é impresso', async () => {
    await expect(servico({ ...BASE, empresaId: 2 }).etiqueta(211, 1)).rejects.toThrow(/não encontrado/i);
  });
});

describe('o ZPL cabe na etiqueta de 100x50', () => {
  // 100x50 mm @203dpi = 800 x 400 pontos. O código de barras tem 80 de altura
  // mais a legenda; o QR ocupa de x=600 para a direita.
  const medir = (zpl: string) => {
    const textos = [...zpl.matchAll(/\^FO(\d+),(\d+)\^FD(.*?)\^FS/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]), txt: m[3] }));
    const barras = /\^FO\d+,(\d+)\^BY2/.exec(zpl)!;
    return { textos, barrasY: Number(barras[1]) };
  };

  it('nenhum texto desce sobre o código de barras, e o código cabe na altura', async () => {
    const { zpl } = await servico(BASE).etiqueta(211, 1);
    const { textos, barrasY } = medir(zpl);
    const ultimo = Math.max(...textos.filter((t) => t.x < 600).map((t) => t.y));
    expect(ultimo + 26).toBeLessThanOrEqual(barrasY);
    expect(barrasY + 80 + 26).toBeLessThanOrEqual(400);
  });

  it('o nome comprido da peça não avança sobre o QR', async () => {
    const svc = servico({ ...BASE, modelagem: 'AVENTAL CURTO (ACIMA DO JOELHO) 70 x 50 cm COM BOLSO FRONTAL E COS SINTETICO' });
    const { zpl } = await svc.etiqueta(211, 1);
    const linha = medir(zpl).textos.find((t) => t.txt.startsWith('AVENTAL'))!;
    expect(linha.txt.length).toBeLessThanOrEqual(44);
  });

  it('o QR identifica a amostra sem entregar a marca nem a tentativa', async () => {
    const svc = servico({ ...BASE, tentativa: 3, artigo: '11 GRASS', marca: 'ADAR' });
    const { zpl } = await svc.etiqueta(211, 1);
    const qr = /\^FDLA,(\{.*?\})\^FS/s.exec(zpl)!;
    const j = JSON.parse(qr[1]);
    expect(j).toMatchObject({ piloto: 'PIL-0208', artigo: '11 GRASS', cor: 'VERDE MUSGO' });
    expect(j.marca).toBeUndefined();
    expect(j.tentativa).toBeUndefined();
  });

  it('acento e caractere de controle do ZPL não quebram a etiqueta', async () => {
    const svc = servico({ ...BASE, clienteNome: 'ATTA ^ GASTRONOMIA ~ LTDA', cor: 'VERDE MUSGO' });
    const { zpl } = await svc.etiqueta(211, 1);
    const linha = medir(zpl).textos.find((t) => t.txt.startsWith('Cliente:'))!;
    expect(linha.txt).not.toMatch(/[\^~]/);
    expect(zpl).toContain('^CI28'); // UTF-8 ligado: acento sai certo na Zebra
  });
});
