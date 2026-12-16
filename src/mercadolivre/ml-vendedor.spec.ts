import { lerSkuMl, pecasDoItem, problemaNaResposta } from './ml-vendedor.service';
import { pendenciaNoTexto, traduzirResposta } from '../equipe/sim-nao';
import { ORDEM_PERSONAS, PERSONAS, personasChamadas } from '../equipe/personas';

describe('Marina / Mercado Livre', () => {
  it('resposta ao comprador não leva para fora do ML', () => {
    expect(problemaNaResposta('Olá! Temos sim o tamanho G em estoque. Obrigado!')).toBeNull();
    expect(problemaNaResposta('Temos os tamanhos 38 40 42 44, pronta entrega.')).toBeNull();
    expect(problemaNaResposta('Custa R$ 1.234,56 o kit com 12 peças.')).toBeNull();
    expect(problemaNaResposta('Chama no whatsapp que te passo')).toMatch(/fora da plataforma/);
    expect(problemaNaResposta('Liga (11) 97620-8741')).toMatch(/telefone/);
    expect(problemaNaResposta('11976208741')).toMatch(/telefone/);
    expect(problemaNaResposta('veja em www.loja.com.br')).toMatch(/link/);
    expect(problemaNaResposta('manda para vendas@empresa.com')).toMatch(/link|e-mail/);
    expect(problemaNaResposta('é possivel se for pedido direto na nossa fabrica')).toMatch(/fora da plataforma/);
  });

  it('"sim" depois do código vira CONFIRMAR ML', () => {
    const p = pendenciaNoTexto('Resposta…\n\nPara publicar no Mercado Livre, o Herberth confirma: CONFIRMAR ML 123456 (vale 2 horas).');
    expect(p).toMatchObject({ tipo: 'ml', codigo: '123456' });
    expect(traduzirResposta(p!, 'pode')).toEqual({ comando: 'CONFIRMAR ML 123456' });
    expect(traduzirResposta(p!, 'não')).toEqual({ nao: true });
  });

  it('Marina entra na equipe e é chamada pelo nome', () => {
    expect(ORDEM_PERSONAS).toContain('ecommerce');
    expect(PERSONAS.ecommerce.apelido).toBe('Marina');
    expect(personasChamadas('Marina, como está o Mercado Livre?')).toEqual(['ecommerce']);
    expect(personasChamadas('comprei 500 ml de tinta')).toEqual([]);
  });
});

describe('Marina / SKU do anúncio → produto, tamanho e kit', () => {
  it('lê código, tamanho e kit no padrão dos anúncios', () => {
    expect(lerSkuMl('PRD-CAL-0018-G1')).toEqual({ codigo: 'PRD-CAL-0018', tamanho: 'G1', porKit: 1 });
    expect(lerSkuMl('PRD-CAL-0018-KIT2-GG')).toEqual({ codigo: 'PRD-CAL-0018', tamanho: 'GG', porKit: 2 });
    expect(lerSkuMl('prd-cal-0018-p')).toEqual({ codigo: 'prd-cal-0018', tamanho: 'P', porKit: 1 });
  });
  it('SKU sem sufixo é o próprio código (não confunde número do código com tamanho)', () => {
    expect(lerSkuMl('BLU00006')).toEqual({ codigo: 'BLU00006', tamanho: null, porKit: 1 });
    expect(lerSkuMl('PRD-CAL-0018')).toEqual({ codigo: 'PRD-CAL-0018', tamanho: null, porKit: 1 });
    expect(lerSkuMl('')).toBeNull();
  });
  it('kit vira peças com o preço dividido; sem centavo sobrando, senão não mexe', () => {
    expect(pecasDoItem(1, 139.9, 2)).toEqual({ quantidade: 2, valorUnit: 69.95 });
    expect(pecasDoItem(3, 139.9, 2)).toEqual({ quantidade: 6, valorUnit: 69.95 });
    expect(pecasDoItem(1, 99.99, 2)).toBeNull();
    expect(pecasDoItem(2, 59.9, 1)).toBeNull();
  });
});
