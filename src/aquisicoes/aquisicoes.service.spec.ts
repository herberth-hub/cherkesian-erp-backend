import { cfopEhVenda, desembolsoPrevisto, estatistica, mesBrasil } from './aquisicoes.service';

describe('Planejamento de Aquisições — base de capacidade', () => {
  it('bonificação e remessa de entrega futura não são venda', () => {
    expect(cfopEhVenda('5101')).toBe(true);
    expect(cfopEhVenda('6116')).toBe(true);
    expect(cfopEhVenda('5910')).toBe(false);
    expect(cfopEhVenda('6910')).toBe(false);
    expect(cfopEhVenda('5117')).toBe(false);
    expect(cfopEhVenda('5101/5910')).toBe(true); // tem venda junto
    expect(cfopEhVenda(null)).toBe(true); // nota antiga sem CFOP gravado
  });

  it('mês é o de Brasília', () => {
    expect(mesBrasil(new Date('2026-12-01T01:00:00Z'))).toBe('2026-11'); // 22h do dia 30/11
    expect(mesBrasil(new Date('2026-12-01T04:00:00Z'))).toBe('2026-12');
  });

  it('estatística dos meses', () => {
    const e = estatistica([100, 200, 300, 400]);
    expect(e.media).toBe(250);
    expect(e.mediana).toBe(250);
    expect(e.minimo).toBe(100);
    expect(e.maximo).toBe(400);
    expect(e.desvio).toBeCloseTo(129.1, 1);
    expect(estatistica([]).meses).toBe(0);
  });

  it('consórcio tira do caixa só o lance; estudo não tira nada', () => {
    expect(desembolsoPrevisto({ modalidade: 'consorcio', valor: 120000, entrada: 60000 })).toBe(60000);
    expect(desembolsoPrevisto({ modalidade: 'a_vista', valor: 129000, entrada: null })).toBe(129000);
    expect(desembolsoPrevisto({ modalidade: 'estudo', valor: null, entrada: null })).toBeNull();
  });
});
