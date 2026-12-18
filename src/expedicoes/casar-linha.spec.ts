/**
 * EXP-0242 (PV205): os dois jalecos do pedido não têm produto cadastrado.
 * Bipar o BRANCO PP casava com a 1ª linha (CINZA) e a trava respondia
 * "Cinza não tem tamanho PP neste pedido".
 */
import { casarLinhaDaPeca, LinhaSnap } from './casar-linha';

const canon = (pid: number | null | undefined) => (pid == null ? null : pid);
const corOk = (a?: string | null, b?: string | null) => !a || !b || String(a).toUpperCase() === String(b).toUpperCase();

const PV205: LinhaSnap[] = [
  { produtoId: null, descricao: 'Jaleco Médico Microfibra Cinza', cor: null },
  { produtoId: null, descricao: 'Jaleco Médico Microfibra Branco', cor: null },
];

describe('casarLinhaDaPeca', () => {
  it('sem produto, casa pela descrição — não cai na 1ª linha', () => {
    const l = casarLinhaDaPeca(PV205, { produtoId: null, descricao: 'Jaleco Médico Microfibra Branco', cor: null }, canon, corOk);
    expect(l?.descricao).toBe('Jaleco Médico Microfibra Branco');
  });

  it('descrição ignora acento, caixa e espaço duplo', () => {
    const l = casarLinhaDaPeca(PV205, { produtoId: null, descricao: 'JALECO MEDICO  MICROFIBRA BRANCO', cor: null }, canon, corOk);
    expect(l?.descricao).toBe('Jaleco Médico Microfibra Branco');
  });

  it('peça sem produto e descrição de fora não casa com nada', () => {
    expect(casarLinhaDaPeca(PV205, { produtoId: null, descricao: 'Calça Brim', cor: null }, canon, corOk)).toBeUndefined();
  });

  it('com produto, continua casando pelo produto e pela cor', () => {
    const itens: LinhaSnap[] = [
      { produtoId: 1, descricao: 'Polo', cor: 'AZUL' },
      { produtoId: 1, descricao: 'Polo', cor: 'PRETO' },
    ];
    expect(casarLinhaDaPeca(itens, { produtoId: 1, descricao: 'Polo', cor: 'PRETO' }, canon, corOk)).toBe(itens[1]);
  });

  it('produto equivalente (canon) casa', () => {
    const itens: LinhaSnap[] = [{ produtoId: 4, descricao: 'Calça', cor: null }];
    const eq = (pid: number | null | undefined) => (pid === 3 ? 4 : pid ?? null);
    expect(casarLinhaDaPeca(itens, { produtoId: 3, descricao: 'Calça X', cor: null }, eq, corOk)).toBe(itens[0]);
  });

  it('peça com produto não casa com linha de outro produto', () => {
    const itens: LinhaSnap[] = [{ produtoId: 1, descricao: 'Polo', cor: null }];
    expect(casarLinhaDaPeca(itens, { produtoId: 2, descricao: 'Polo', cor: null }, canon, corOk)).toBeUndefined();
  });
});
