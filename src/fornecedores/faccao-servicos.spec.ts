import {
  SERVICOS_FACCAO,
  divergenciaCustoFaccao,
  ehFaccao,
  normalizarServico,
  resumirServicosDoProduto,
  servicoDaOperacao,
  validarPreco,
} from './faccao-servicos';

describe('serviços de facção', () => {
  it('lista fechada: os cinco serviços pedidos, na ordem da tela', () => {
    expect(SERVICOS_FACCAO.map((s) => s.chave)).toEqual(['costura', 'corte', 'acabamento', 'bordado', 'silk']);
    expect(SERVICOS_FACCAO.find((s) => s.chave === 'acabamento')?.rotulo).toBe('Dobra, acabamento e embalagem');
  });

  it('normaliza chave ou rótulo, sem acento e sem caixa; fora da lista é recusado', () => {
    expect(normalizarServico('COSTURA')).toBe('costura');
    expect(normalizarServico('dobra, acabamento e embalagem')).toBe('acabamento');
    expect(normalizarServico(' Silk ')).toBe('silk');
    expect(normalizarServico('lavanderia')).toBeNull();
    expect(normalizarServico('')).toBeNull();
  });

  it('operação da OS → serviço; ambígua não sugere nada', () => {
    expect(servicoDaOperacao('Costura')).toBe('costura');
    expect(servicoDaOperacao('Costura Externa')).toBe('costura');
    expect(servicoDaOperacao('Dobra e embalagem')).toBe('acabamento');
    expect(servicoDaOperacao('Estamparia/Bordado')).toBeNull(); // dois serviços
    expect(servicoDaOperacao('Bordado')).toBe('bordado');
    expect(servicoDaOperacao('Serigrafia')).toBe('silk');
    expect(servicoDaOperacao(null)).toBeNull();
  });

  it('reconhece facção pela marca do cadastro ou pelo tipo escrito', () => {
    expect(ehFaccao({ faccao: true, tipo: 'MOTORISTA' })).toBe(true);
    expect(ehFaccao({ faccao: false, tipo: 'Facção' })).toBe(true);
    expect(ehFaccao({ faccao: false, tipo: 'Confecção / Facção' })).toBe(true);
    expect(ehFaccao({ faccao: false, tipo: 'SILK' })).toBe(true);
    expect(ehFaccao({ faccao: false, tipo: 'Tecido/Malha' })).toBe(false);
    expect(ehFaccao({ faccao: false, tipo: null })).toBe(false);
    expect(ehFaccao(null)).toBe(false);
  });

  it('preço: positivo, 2 casas, aceita vírgula, barra valor absurdo', () => {
    expect(validarPreco('9,00')).toEqual({ preco: 9 });
    expect(validarPreco(1.999)).toEqual({ preco: 2 });
    expect(validarPreco(0).erro).toMatch(/maior que zero/);
    expect(validarPreco('abc').erro).toBeDefined();
    expect(validarPreco(9000).erro).toMatch(/total da OS/);
  });

  const linhas = [
    { servico: 'costura', preco: 9, fornecedorId: 1, fornecedorNome: 'KASIUK' },
    { servico: 'costura', preco: 8.5, fornecedorId: 2, fornecedorNome: 'OFICINA B' },
    { servico: 'corte', preco: 1.2, fornecedorId: 1, fornecedorNome: 'KASIUK' },
    { servico: 'bordado', preco: 3.5, fornecedorId: 3, fornecedorNome: 'BORDADOS C' },
    { servico: 'inexistente', preco: 99, fornecedorId: 9, fornecedorNome: 'X' },
  ];

  it('resume por serviço: quem faz, menor e maior; soma por grupo de custo', () => {
    const r = resumirServicosDoProduto(linhas);
    expect(r.servicos.map((s) => s.servico)).toEqual(['costura', 'corte', 'bordado']);
    const costura = r.servicos[0];
    expect(costura.ofertas.map((o) => o.fornecedorNome)).toEqual(['OFICINA B', 'KASIUK']);
    expect([costura.menor, costura.maior]).toEqual([8.5, 9]);
    expect(r.faccao).toEqual({ menor: 9.7, maior: 10.2 }); // costura + corte
    expect(r.aplicacao).toEqual({ menor: 3.5, maior: 3.5 }); // bordado não entra na facção
  });

  it('sem serviços, não há soma', () => {
    expect(resumirServicosDoProduto([])).toEqual({ servicos: [], faccao: null, aplicacao: null });
  });

  it('divergência: avisa quando o lançado no produto sai da faixa da tabela', () => {
    const r = resumirServicosDoProduto(linhas);
    expect(divergenciaCustoFaccao(10, r)).toBeNull(); // dentro de 9,70–10,20
    expect(divergenciaCustoFaccao(9, r)).toMatch(/Facção lançada no produto \(R\$ 9,00\) difere.*R\$ 9,70 a R\$ 10,20/);
    expect(divergenciaCustoFaccao(0, r)).toMatch(/Facção não lançada no produto, mas a tabela.*soma R\$ 9,70 a R\$ 10,20/);
    expect(divergenciaCustoFaccao(9, resumirServicosDoProduto([]))).toBeNull();
  });

  it('uma facção só por serviço: faixa vira um valor único', () => {
    const r = resumirServicosDoProduto([{ servico: 'costura', preco: 9, fornecedorId: 1, fornecedorNome: 'KASIUK' }]);
    expect(divergenciaCustoFaccao(0, r)).toMatch(/soma R\$ 9,00 por peça \(costura R\$ 9,00\)/);
    expect(divergenciaCustoFaccao(9, r)).toBeNull();
  });
});
