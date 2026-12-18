import { conformidadeDoProduto, linhaEmTexto, planoDeEmbalagem, textoDaCotacao, EmbalagemPadrao, ProdutoEmb } from './plano-embalagem';

const CAIXA: EmbalagemPadrao = { id: 1, tipo: 'caixa', nome: 'Caixa Master', pesoVazio: 0.7, comprimento: 61, largura: 40, altura: 36, capacidade: null };
const FARDO: EmbalagemPadrao = { id: 2, tipo: 'fardo', nome: 'Fardo Canelinha', pesoVazio: 0.2, comprimento: 60, largura: 26, altura: 50, capacidade: 60 };
const prod = (id: number, extra: Partial<ProdutoEmb> = {}): ProdutoEmb => ({
  id, codigo: `PRD-${id}`, descricao: `PRODUTO ${id}`, pesoUnitario: 0.18, pesoPorTamanho: null,
  caixaId: null, pecasPorCaixa: null, fardoId: 2, pecasPorFardo: 60, ...extra,
});

describe('planoDeEmbalagem', () => {
  it('conta volumes, peso e cubagem de um item que enche fardos inteiros', () => {
    const p = planoDeEmbalagem([{ produtoId: 1, quantidade: 120 }], [prod(1)], [FARDO], { pesoEmbalagemUnit: 0.05 });
    expect(p.volumes).toBe(2);
    expect(p.pecas).toBe(120);
    expect(p.pesoLiquido).toBe(21.6);            // 120 × 0,18
    expect(p.pesoBruto).toBe(28);                // 21,6 + 2 × 0,2 + 120 × 0,05
    expect(p.cubagemM3).toBe(0.156);             // 0,60 × 0,26 × 0,50 × 2
    expect(p.linhas[0]).toMatchObject({ nome: 'Fardo Canelinha', volumes: 2, dimensoes: '60 x 26 x 50', pesoBrutoPorVolume: 14 });
    expect(p.completo).toBe(true);
    expect(p.pendencias).toEqual([]);
  });

  it('separa o volume cheio do último (80 peças em fardo de 60 = 60 + 20), cada um com o seu peso', () => {
    const p = planoDeEmbalagem([{ produtoId: 1, quantidade: 80 }], [prod(1, { pesoUnitario: 0.5 })], [FARDO], { pesoEmbalagemUnit: 0.05 });
    expect(p.pesoBruto).toBe(44.4);              // 40 + 2 × 0,2 + 80 × 0,05
    expect(p.linhas[0].faixas).toEqual([
      { volumes: 1, pecas: 60, pesoBrutoPorVolume: 33.2 },   // 60 × 0,5 + 0,2 + 60 × 0,05
      { volumes: 1, pecas: 20, pesoBrutoPorVolume: 11.2 },   // 20 × 0,5 + 0,2 + 20 × 0,05
    ]);
  });

  it('volumes todos cheios ficam numa faixa só', () => {
    const p = planoDeEmbalagem([{ produtoId: 1, quantidade: 120 }], [prod(1)], [FARDO], { pesoEmbalagemUnit: 0.05 });
    expect(p.linhas[0].faixas).toEqual([{ volumes: 2, pecas: 60, pesoBrutoPorVolume: 14 }]);
  });

  it('o texto da cotação diz cada fardo com as suas peças e o seu peso', () => {
    const plano = planoDeEmbalagem([{ produtoId: 1, quantidade: 140 }], [prod(1, { pesoUnitario: 0.5 })], [FARDO], { pesoEmbalagemUnit: 0.05 });
    const txt = textoDaCotacao({ pedido: 'PV1', remetente: { nome: 'A', cidadeUf: null, cep: null }, destinatario: { nome: 'B', endereco: null, cidadeUf: null, cep: null }, valorMercadoria: 1, plano });
    expect(txt).toContain('• 2 fardos Fardo Canelinha (60 x 26 x 50 cm) com 60 peças — 33,2 kg cada');
    expect(txt).toContain('• 1 fardo Fardo Canelinha (60 x 26 x 50 cm) com 20 peças — 11,2 kg');
  });

  it('arredonda o último volume para cima', () => {
    const p = planoDeEmbalagem([{ produtoId: 1, quantidade: 61 }], [prod(1)], [FARDO]);
    expect(p.volumes).toBe(2);
  });

  it('CONSOLIDA itens que dividem a mesma embalagem (5 itens de 10 peças = 1 fardo, não 5)', () => {
    const itens = [1, 2, 3, 4, 5].map((id) => ({ produtoId: id, quantidade: 10 }));
    const p = planoDeEmbalagem(itens, [1, 2, 3, 4, 5].map((id) => prod(id)), [FARDO]);
    expect(p.volumes).toBe(1);
    expect(p.linhas).toHaveLength(1);
    expect(p.linhas[0].pecas).toBe(50);
  });

  it('soma a ocupação de produtos com encaixes diferentes na mesma embalagem', () => {
    // 30 de um produto que leva 60 por fardo (meio fardo) + 20 de outro que leva 40 (meio fardo) = 1 fardo.
    const p = planoDeEmbalagem(
      [{ produtoId: 1, quantidade: 30 }, { produtoId: 2, quantidade: 20 }],
      [prod(1), prod(2, { pecasPorFardo: 40 })], [FARDO]);
    expect(p.volumes).toBe(1);
  });

  it('usa a grade e o peso por tamanho quando existem', () => {
    const p = planoDeEmbalagem(
      [{ produtoId: 1, quantidade: 30, grade: { P: 10, G4: 20 } }],
      [prod(1, { pesoPorTamanho: { G4: 0.3 } })], [FARDO]);
    expect(p.pecas).toBe(30);
    expect(p.pesoLiquido).toBe(7.8);             // 10 × 0,18 + 20 × 0,30
  });

  it('sem pecasPorFardo no produto, usa a capacidade cadastrada na embalagem', () => {
    const p = planoDeEmbalagem([{ produtoId: 1, quantidade: 120 }], [prod(1, { pecasPorFardo: null })], [FARDO]);
    expect(p.volumes).toBe(2);
    expect(p.completo).toBe(true);
  });

  it('produto com caixa E fardo: caixa por padrão, fardo quando o pedido prefere', () => {
    const duplo = prod(1, { caixaId: 1, pecasPorCaixa: 50 });
    const padrao = planoDeEmbalagem([{ produtoId: 1, quantidade: 100 }], [duplo], [CAIXA, FARDO]);
    expect(padrao.linhas[0].tipo).toBe('caixa');
    expect(padrao.volumes).toBe(2);
    expect(padrao.podeEscolher).toBe(true);
    const emFardo = planoDeEmbalagem([{ produtoId: 1, quantidade: 100 }], [duplo], [CAIXA, FARDO], { preferencia: 'fardo' });
    expect(emFardo.linhas[0].tipo).toBe('fardo');
    expect(emFardo.preferencia).toBe('fardo');
  });

  it('preferência que o produto não aceita não vira pendência: vai na que ele tem', () => {
    const p = planoDeEmbalagem([{ produtoId: 1, quantidade: 60 }], [prod(1)], [FARDO], { preferencia: 'caixa' });
    expect(p.linhas[0].tipo).toBe('fardo');
    expect(p.completo).toBe(true);
  });

  it('NÃO presume peso: produto sem peso vira pendência e o plano fica incompleto', () => {
    const p = planoDeEmbalagem([{ produtoId: 1, quantidade: 60 }], [prod(1, { pesoUnitario: null })], [FARDO]);
    expect(p.completo).toBe(false);
    expect(p.pecasSemPeso).toBe(60);
    expect(p.volumes).toBe(1);                   // os volumes continuam conhecidos
    expect(p.pendencias).toEqual([{ produtoId: 1, codigo: 'PRD-1', descricao: 'PRODUTO 1', pecas: 60, falta: ['peso'] }]);
  });

  it('NÃO presume embalagem: produto sem embalagem não soma volume', () => {
    const p = planoDeEmbalagem([{ produtoId: 1, quantidade: 60 }], [prod(1, { fardoId: null, pecasPorFardo: null })], [FARDO]);
    expect(p.volumes).toBe(0);
    expect(p.pecasSemEmbalagem).toBe(60);
    expect(p.cubagemM3).toBeNull();
    expect(p.completo).toBe(false);
    expect(p.pendencias[0].falta).toEqual(['embalagem']);
  });

  it('item em texto livre (sem produto do catálogo) é pendência própria', () => {
    const p = planoDeEmbalagem([{ produtoId: null, descricao: 'Camiseta especial', quantidade: 10 }], [], [FARDO]);
    expect(p.completo).toBe(false);
    expect(p.pendencias).toEqual([{ produtoId: null, codigo: null, descricao: 'Camiseta especial', pecas: 10, falta: ['produto'] }]);
  });

  it('embalagem sem as três medidas: há volume e peso, mas a cubagem não é inventada', () => {
    const semAltura = { ...FARDO, altura: null };
    const p = planoDeEmbalagem([{ produtoId: 1, quantidade: 60 }], [prod(1)], [semAltura]);
    expect(p.volumes).toBe(1);
    expect(p.cubagemM3).toBeNull();
    expect(p.linhas[0].dimensoes).toBeNull();
    expect(p.completo).toBe(false);
  });

  it('pedido misto: uma linha por embalagem, a maior primeiro', () => {
    const p = planoDeEmbalagem(
      [{ produtoId: 1, quantidade: 180 }, { produtoId: 2, quantidade: 50 }],
      [prod(1), prod(2, { fardoId: null, pecasPorFardo: null, caixaId: 1, pecasPorCaixa: 50 })], [CAIXA, FARDO]);
    expect(p.linhas.map((l) => [l.tipo, l.volumes])).toEqual([['fardo', 3], ['caixa', 1]]);
    expect(p.volumes).toBe(4);
  });
});

describe('conformidadeDoProduto', () => {
  const embs = new Map([[1, CAIXA], [2, FARDO]]);
  it('conforme = peso e embalagem com capacidade', () => {
    expect(conformidadeDoProduto(prod(1), embs)).toEqual([]);
    expect(conformidadeDoProduto(prod(1, { pesoUnitario: 0, pesoPorTamanho: { M: 0.2 } }), embs)).toEqual([]);
  });
  it('aponta o que falta', () => {
    expect(conformidadeDoProduto(prod(1, { pesoUnitario: null, fardoId: null }), embs)).toEqual(['peso', 'embalagem']);
    // Caixa escolhida sem dizer quantas cabem (e a caixa não tem capacidade): não serve.
    expect(conformidadeDoProduto(prod(1, { fardoId: null, pecasPorFardo: null, caixaId: 1 }), embs)).toEqual(['embalagem']);
  });
});

describe('texto da cotação', () => {
  const plano = planoDeEmbalagem([{ produtoId: 1, quantidade: 120 }], [prod(1)], [FARDO], { pesoEmbalagemUnit: 0.05 });
  it('fala o volume como se fala ao cliente', () => {
    expect(linhaEmTexto(plano.linhas[0])).toBe('2 fardos Fardo Canelinha (60 x 26 x 50 cm)');
  });
  it('leva o que a transportadora precisa — e nenhum preço unitário', () => {
    const t = textoDaCotacao({
      pedido: 'PV300',
      remetente: { nome: 'HC QUALITY', cidadeUf: 'Barueri/SP', cep: '06460-040' },
      destinatario: { nome: 'CLIENTE X', endereco: 'Rua A, 10 — Centro', cidadeUf: 'Belo Horizonte/MG', cep: '30110-000' },
      valorMercadoria: 4500,
      plano,
    });
    expect(t).toContain('COTAÇÃO DE FRETE — pedido PV300');
    expect(t).toContain('Remetente: HC QUALITY — Barueri/SP — CEP 06460-040');
    expect(t).toContain('Destinatário: CLIENTE X — Belo Horizonte/MG — CEP 30110-000');
    expect(t).toContain('Volumes: 2');
    expect(t).toContain('2 fardos Fardo Canelinha (60 x 26 x 50 cm) com 60 peças — 14,0 kg cada');
    expect(t).toContain('Peso bruto total: 28,0 kg · Cubagem: 0,156 m³');
    expect(t).toContain('Valor da mercadoria: R$ 4.500,00'); // espaço comum, não o nbsp do Intl
  });
});
