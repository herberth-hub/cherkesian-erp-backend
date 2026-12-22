import { normalizarNumeroDoc } from './equipe.service';

describe('número do documento oficial (Ricardo/equipe)', () => {
  it.each([
    ['proposta', 'pv 279', 'PV279'], ['proposta', 'PV-279', 'PV279'], ['pedido', '279', 'PV279'], ['pedido', 'PV237-3', 'PV237-3'],
    ['op', 'op 304', 'OP-0304'], ['op', 'OP-0613', 'OP-0613'], ['op', '304', 'OP-0304'],
    ['ordem_compra', 'oc 88', 'OC-0088'], ['ordem_compra', 'OC-0088', 'OC-0088'],
    ['nf', '2917', '2917'], ['nf', 'NF 2917', '2917'], ['nf', '1/002917', '2917'], ['nf', 'NF-e 002917', '2917'],
  ])('%s %s → %s', (tipo, bruto, esperado) => expect(normalizarNumeroDoc(tipo, bruto)).toBe(esperado));
});
