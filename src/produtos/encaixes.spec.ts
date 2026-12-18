import { linhaEncaixe, normalizarEncaixes } from './encaixes';

describe('sugestão de encaixe (CAD/Audaces)', () => {
  it('ordena do maior aproveitamento para o menor e descarta linha incompleta', () => {
    const e = normalizarEncaixes([
      { tecido: 'tubular', largura: 0.9, tamanhos: 'M + G', aproveitamento: 76 },
      { tecido: 'ramado', largura: '1,75', tamanhos: 'P + GG', aproveitamento: '82' },
      { tecido: 'ramado', largura: 1.6, tamanhos: '', aproveitamento: 90 },
      { tecido: 'ramado', largura: 0, tamanhos: 'M', aproveitamento: 70 },
    ]);
    expect(e.map((x) => x.tamanhos)).toEqual(['P + GG', 'M + G']);
    expect(e[0]).toEqual({ tecido: 'ramado', largura: 1.75, tamanhos: 'P + GG', aproveitamento: 82 });
  });

  it('formata a linha impressa na OP', () => {
    expect(linhaEncaixe({ tecido: 'ramado', largura: 1.75, tamanhos: 'P + GG', aproveitamento: 82 }))
      .toEqual(['Ramado', '1,75 m', 'P + GG', '82%', '—']);
    expect(linhaEncaixe({ tecido: 'tubular', largura: 0.9, tamanhos: 'M', aproveitamento: 78.5, obs: 'gola' }))
      .toEqual(['Tubular', '0,90 m', 'M', '78,5%', 'gola']);
  });

  it('sem nada gravado não imprime nada', () => {
    expect(normalizarEncaixes(null)).toEqual([]);
    expect(normalizarEncaixes('x')).toEqual([]);
  });
});
