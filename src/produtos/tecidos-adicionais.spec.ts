import { consumoPadrao, limparPorTamanho, planejarTecidosAdicionais, rotuloTecido } from './tecidos-adicionais';

describe('tecidos adicionais do produto', () => {
  // Receita de uma jaqueta: 10 = tecido principal, 20 = forro, 90 = zíper (aviamento).
  const existentes = [
    { id: 1, materialId: 10 },
    { id: 2, materialId: 20 },
    { id: 3, materialId: 90 },
    { id: 4, materialId: null }, // linha por família (cor resolvida no pedido)
  ];

  it('rotula secundário, terceiro, quarto… e segue numerando depois do décimo', () => {
    expect(rotuloTecido(0)).toBe('Tecido secundário');
    expect(rotuloTecido(1)).toBe('Tecido terceiro');
    expect(rotuloTecido(2)).toBe('Tecido quarto');
    expect(rotuloTecido(9)).toBe('11º tecido');
  });

  it('limpa o consumo por tamanho: só valores positivos, chave em maiúsculas', () => {
    expect(limparPorTamanho({ pp: '0.35', M: 0.4, G: 0, GG: '', g1: 'x', ' ': 2 })).toEqual({ PP: 0.35, M: 0.4 });
    expect(limparPorTamanho(null)).toEqual({});
  });

  it('sem consumo padrão, usa o MAIOR consumo por tamanho', () => {
    expect(consumoPadrao('', { PP: 0.3, G4: 0.52 })).toBe(0.52);
    expect(consumoPadrao(0.4, { PP: 0.3, G4: 0.52 })).toBe(0.4);
    expect(consumoPadrao(null, {})).toBe(0);
  });

  it('cria o tecido novo com consumo por tamanho', () => {
    const p = planejarTecidosAdicionais({
      existentes,
      principalMaterialId: 10,
      tecidos: [{ materialId: 30, quantidade: 0.25, unidade: 'm', porTamanho: { p: 0.22, G: 0.28 } }],
    });
    expect(p.erros).toEqual([]);
    expect(p.criar).toEqual([{ materialId: 30, quantidade: 0.25, unidade: 'm', porTamanho: { P: 0.22, G: 0.28 } }]);
    expect(p.atualizar).toEqual([]);
    expect(p.remover).toEqual([]);
  });

  it('atualiza a linha existente, inclusive trocando o tecido', () => {
    const p = planejarTecidosAdicionais({
      existentes,
      principalMaterialId: 10,
      tecidos: [{ id: 2, materialId: 21, quantidade: 1.1, unidade: 'kg' }],
    });
    expect(p.erros).toEqual([]);
    expect(p.atualizar).toEqual([{ id: 2, materialId: 21, quantidade: 1.1, unidade: 'kg', porTamanho: {} }]);
  });

  it('lista vazia NÃO apaga nada: remoção só por id explícito', () => {
    const p = planejarTecidosAdicionais({ existentes, principalMaterialId: 10, tecidos: [] });
    expect(p).toEqual({ criar: [], atualizar: [], remover: [], erros: [] });
  });

  it('remove só linha deste produto e ignora id de outro produto', () => {
    const p = planejarTecidosAdicionais({ existentes, principalMaterialId: 10, tecidos: [], removidos: [2, 999, 2] });
    expect(p.remover).toEqual([2]);
  });

  it('não remove uma linha que a tela ainda está mostrando', () => {
    const p = planejarTecidosAdicionais({
      existentes,
      principalMaterialId: 10,
      tecidos: [{ id: 2, materialId: 20, quantidade: 0.9 }],
      removidos: [2],
    });
    expect(p.remover).toEqual([]);
    expect(p.atualizar).toHaveLength(1);
  });

  it('recusa o mesmo tecido do principal', () => {
    const p = planejarTecidosAdicionais({ existentes, principalMaterialId: 10, tecidos: [{ materialId: 10, quantidade: 0.5 }] });
    expect(p.erros[0]).toMatch(/Tecido secundário: é o mesmo tecido do principal/);
    expect(p.criar).toEqual([]);
  });

  it('recusa tecido repetido em duas linhas', () => {
    const p = planejarTecidosAdicionais({
      existentes,
      principalMaterialId: 10,
      tecidos: [
        { materialId: 30, quantidade: 0.5 },
        { materialId: 30, quantidade: 0.2 },
      ],
    });
    expect(p.criar).toHaveLength(1);
    expect(p.erros[0]).toMatch(/Tecido terceiro: este tecido já foi informado/);
  });

  it('recusa linha nova com material que já está na receita (ex.: aviamento)', () => {
    const p = planejarTecidosAdicionais({ existentes, principalMaterialId: 10, tecidos: [{ materialId: 90, quantidade: 1 }] });
    expect(p.erros[0]).toMatch(/já está na receita/);
  });

  it('pode reaproveitar o material de uma linha que está sendo removida', () => {
    const p = planejarTecidosAdicionais({
      existentes,
      principalMaterialId: 10,
      tecidos: [{ materialId: 20, quantidade: 0.8 }],
      removidos: [2],
    });
    expect(p.erros).toEqual([]);
    expect(p.remover).toEqual([2]);
    expect(p.criar).toHaveLength(1);
  });

  it('exige consumo e material válido, e não aceita id de outro produto', () => {
    const p = planejarTecidosAdicionais({
      existentes,
      principalMaterialId: 10,
      tecidos: [
        { materialId: 30 },
        { materialId: 0, quantidade: 1 },
        { id: 777, materialId: 31, quantidade: 1 },
      ],
    });
    expect(p.erros).toHaveLength(3);
    expect(p.erros[0]).toMatch(/Tecido secundário: informe o consumo/);
    expect(p.erros[1]).toMatch(/Tecido terceiro: escolha um tecido/);
    expect(p.erros[2]).toMatch(/Tecido quarto: a linha da receita não pertence/);
    expect(p.criar).toEqual([]);
    expect(p.atualizar).toEqual([]);
  });

  it('só por tamanho: o consumo padrão vira o maior da grade', () => {
    const p = planejarTecidosAdicionais({
      existentes,
      principalMaterialId: 10,
      tecidos: [{ materialId: 30, porTamanho: { PP: 0.2, G3: 0.31 } }],
    });
    expect(p.criar[0].quantidade).toBe(0.31);
  });

  it('sem tecido principal definido também funciona', () => {
    const p = planejarTecidosAdicionais({ existentes: [], tecidos: [{ materialId: 30, quantidade: 1.2 }] });
    expect(p.erros).toEqual([]);
    expect(p.criar).toHaveLength(1);
  });
});
