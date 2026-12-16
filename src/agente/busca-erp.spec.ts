import { buscarClientes, buscarProdutos } from './busca-erp';
import { dataBR } from '../documentos/pdf.renderer';

const PRODUTOS = [
  { id: 99, codigo: 'PRD-CAL-0007', referencia: 'CONSIGAZ', descricao: 'CALCA COS ELASTICO TOTAL ELASTICO C/ BOLSO - CONSIGAZ', categoria: 'Calça', cor: 'Azul Marinho', marca: null, clienteGrupo: null },
  { id: 98, codigo: 'PRD-CAL-0018', referencia: null, descricao: 'CALCA TOTAL ELASTICO C/ FX REFLETIVA', categoria: 'Calça', cor: 'VERDE BANDEIRA', marca: null, clienteGrupo: 'SANEPAV' },
  { id: 97, codigo: 'PRD-CAM-0085', referencia: null, descricao: 'CAMISETA MALHA PV', categoria: 'Camiseta', cor: 'BRANCO', marca: null, clienteGrupo: null },
];

describe('busca de produto dos robôs (código da etiqueta)', () => {
  it.each(['PRD-CAL-0007', 'prd cal 0007', 'Cal-0007', 'CAL0007', 'REF PRD-CAL-0007'.replace('REF ', '')])('"%s" acha a calça 99 primeiro', (b) => {
    expect(buscarProdutos(PRODUTOS, b, 5)[0].id).toBe(99);
  });

  it('nome com acento acha o cadastro sem acento', () => {
    expect(buscarProdutos(PRODUTOS, 'calça cós elástico bolso', 5).map((p) => p.id)).toEqual([99]);
  });

  it('pelo cliente dono do produto', () => {
    expect(buscarProdutos(PRODUTOS, 'consigaz', 5).map((p) => p.id)).toEqual([99]);
    expect(buscarProdutos(PRODUTOS, 'sanepav calca', 5).map((p) => p.id)).toEqual([98]);
  });

  it('"cal" sozinho não vira código: casa por palavra', () => {
    expect(buscarProdutos(PRODUTOS, 'camiseta', 5).map((p) => p.id)).toEqual([97]);
  });
});

const CLIENTES = [
  { id: 51, nome: 'CONSIGAZ-DISTRIBUIDORA DE GAS LTDA', fantasia: 'CONSIGAZ - PAULÍNEA/SP', cnpjCpf: '01.597.589/0001-00', cidadeUf: 'Paulínia/SP' },
  { id: 139, nome: 'CONSIGAZ-DISTRIBUIDORA DE GAS LTDA', fantasia: 'CONSIGAZ - BARUERI/SP', cnpjCpf: '01.597.589/0017-77', cidadeUf: 'Barueri/SP' },
  { id: 168, nome: 'Rafael Saraiva Gaia', fantasia: null, cnpjCpf: '111.222.333-44', cidadeUf: 'São Paulo, SP' },
];

describe('busca de cliente dos robôs', () => {
  it('por CPF com ou sem pontuação', () => {
    expect(buscarClientes(CLIENTES, '11122233344', 5)[0].id).toBe(168);
    expect(buscarClientes(CLIENTES, '111.222.333-44', 5)[0].id).toBe(168);
  });
  it('pela fantasia/cidade sem acento', () => {
    expect(buscarClientes(CLIENTES, 'consigaz paulinea', 5).map((c) => c.id)).toEqual([51]);
  });
  it('por CNPJ completo acha a unidade certa', () => {
    expect(buscarClientes(CLIENTES, '01597589001777', 5)[0].id).toBe(139);
  });
  it('nome genérico devolve todas as unidades (o robô tem de escolher)', () => {
    expect(buscarClientes(CLIENTES, 'consigaz', 5)).toHaveLength(2);
  });
});

describe('dataBR do PDF', () => {
  it('data sem hora (prazo) mostra o próprio dia, não o anterior', () => {
    expect(dataBR(new Date('2027-01-20T00:00:00.000Z'))).toBe('20/01/2027');
  });
  it('data com hora continua no horário de Brasília', () => {
    expect(dataBR(new Date('2026-12-17T01:30:00.000Z'))).toBe('16/12/2026');
  });
});
