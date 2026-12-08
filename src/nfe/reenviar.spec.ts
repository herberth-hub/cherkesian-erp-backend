import { camposDestinatario, hojeSaoPaulo, prepararReenvio } from './reenviar';

/**
 * Reenviar nota rejeitada: reaproveita o envio original e reaplica o cadastro
 * do destinatário. Os casos abaixo são os das notas reais que ficaram presas em
 * dez/2026 (rejeição 232 — "IE do destinatário não informada").
 */
const AGORA = new Date('2026-12-08T15:00:00.000Z'); // 12h em São Paulo

const payloadFma = () => ({
  natureza_operacao: 'Venda de mercadoria',
  data_emissao: '2026-12-07T22:05:00.000Z',
  serie: '2',
  numero: 12,
  cnpj_emitente: '37094787000108',
  nome_destinatario: 'FMA PLÁSTICOS LTDA',
  cnpj_destinatario: '30459307000116',
  inscricao_estadual_destinatario: null,
  indicador_inscricao_estadual_destinatario: 9,
  logradouro_destinatario: 'Rua A',
  numero_destinatario: '10',
  bairro_destinatario: 'Centro',
  municipio_destinatario: 'BARUERI',
  uf_destinatario: 'SP',
  cep_destinatario: '06400000',
  valor_total: 6400,
  duplicatas: [{ numero: '001', data_vencimento: '2026-12-07', valor: 6400 }],
  informacoes_adicionais_contribuinte: 'Pedido de venda: PV125-1 | Vencimento: 07/12/2026 | PIX 123',
  items: [{ numero_item: 1, descricao: 'CALÇA', cfop: '5101', valor_bruto: 6400 }],
});

const cadastroFma = (extra: Record<string, unknown> = {}) => ({
  nome: 'FMA PLÁSTICOS LTDA',
  cnpjCpf: '30.459.307/0001-16',
  inscricaoEstadual: null as string | null,
  indicadorIE: null as number | null,
  logradouro: 'Rua A',
  numeroEndereco: '10',
  bairro: 'Centro',
  municipio: 'BARUERI',
  uf: 'SP',
  cep: '06400-000',
  ...extra,
});

describe('camposDestinatario — regra de IE (a mesma da emissão)', () => {
  it('contribuinte com IE válida: manda a IE', () => {
    const c = camposDestinatario(cadastroFma({ inscricaoEstadual: '206.123.456.110', indicadorIE: 1 }));
    expect(c.inscricao_estadual_destinatario).toBe('206123456110');
    expect(c.indicador_inscricao_estadual_destinatario).toBe(1);
  });

  it('IE no cadastro mas marcado "não contribuinte": NÃO manda a IE (caso do shopping)', () => {
    const c = camposDestinatario(cadastroFma({ inscricaoEstadual: '162177466111', indicadorIE: 9 }));
    expect(c.inscricao_estadual_destinatario).toBeNull();
    expect(c.indicador_inscricao_estadual_destinatario).toBe(9);
  });

  it('marcado contribuinte sem IE: cai para não contribuinte (senão a SEFAZ recusa)', () => {
    const c = camposDestinatario(cadastroFma({ indicadorIE: 1 }));
    expect(c.indicador_inscricao_estadual_destinatario).toBe(9);
    expect(c.inscricao_estadual_destinatario).toBeNull();
  });

  it('CPF vai na chave de CPF', () => {
    const c = camposDestinatario(cadastroFma({ cnpjCpf: '123.456.789-09' }));
    expect(c.cpf_destinatario).toBe('12345678909');
    expect('cnpj_destinatario' in c).toBe(false);
  });
});

describe('prepararReenvio', () => {
  it('IE corrigida no cadastro: entra no payload e aparece na lista do que mudou', () => {
    const r = prepararReenvio(payloadFma(), cadastroFma({ inscricaoEstadual: '206123456110', indicadorIE: 1 }), AGORA);
    expect(r.bloqueio).toBeUndefined();
    expect(r.payload.inscricao_estadual_destinatario).toBe('206123456110');
    expect(r.payload.indicador_inscricao_estadual_destinatario).toBe(1);
    expect(r.alteracoes).toContain('Inscrição estadual: (vazio) → 206123456110');
    expect(r.alteracoes).toContain('Indicador de IE: não contribuinte → contribuinte');
  });

  it('cadastro igual ao que foi enviado: nada de destinatário na lista (o usuário vê que não corrigiu)', () => {
    const p = payloadFma();
    p.duplicatas = [{ numero: '001', data_vencimento: '2026-12-20', valor: 6400 }];
    const r = prepararReenvio(p, cadastroFma(), AGORA);
    expect(r.alteracoes).toEqual([]);
  });

  it('mantém número, série, itens e valor — é a MESMA nota', () => {
    const r = prepararReenvio(payloadFma(), cadastroFma({ inscricaoEstadual: '206123456110', indicadorIE: 1 }), AGORA);
    expect(r.payload.numero).toBe(12);
    expect(r.payload.serie).toBe('2');
    expect(r.payload.valor_total).toBe(6400);
    expect(r.payload.items).toEqual(payloadFma().items);
  });

  it('data de emissão passa a ser a do reenvio', () => {
    const r = prepararReenvio(payloadFma(), null, AGORA);
    expect(r.payload.data_emissao).toBe(AGORA.toISOString());
  });

  it('duplicata vencida antes da nova emissão é trazida para hoje, e o texto acompanha', () => {
    const r = prepararReenvio(payloadFma(), null, AGORA);
    expect((r.payload.duplicatas as Array<{ data_vencimento: string }>)[0].data_vencimento).toBe('2026-12-08');
    expect(r.payload.informacoes_adicionais_contribuinte).toBe('Pedido de venda: PV125-1 | Vencimento: 08/12/2026 | PIX 123');
    expect(r.alteracoes[0]).toMatch(/Vencimento da duplicata 001: 07\/12\/2026 → 08\/12\/2026/);
  });

  it('duplicata futura não é tocada', () => {
    const p = payloadFma();
    p.duplicatas = [{ numero: '001', data_vencimento: '2027-01-05', valor: 6400 }];
    const r = prepararReenvio(p, null, AGORA);
    expect((r.payload.duplicatas as Array<{ data_vencimento: string }>)[0].data_vencimento).toBe('2027-01-05');
  });

  it('UF mudou: bloqueia (CFOP e ICMS dependem dela)', () => {
    const r = prepararReenvio(payloadFma(), cadastroFma({ uf: 'MG' }), AGORA);
    expect(r.bloqueio).toMatch(/UF do destinatário mudou de SP para MG/);
  });

  it('sem cadastro (destinatário não é cliente): reenvia o payload como estava', () => {
    const r = prepararReenvio(payloadFma(), null, AGORA);
    expect(r.bloqueio).toBeUndefined();
    expect(r.payload.cnpj_destinatario).toBe('30459307000116');
    expect(r.payload.indicador_inscricao_estadual_destinatario).toBe(9);
  });

  it('nota sem o envio original guardado: bloqueia', () => {
    expect(prepararReenvio(null, cadastroFma(), AGORA).bloqueio).toMatch(/não guardou os dados do envio/);
    expect(prepararReenvio({ numero: 1, items: [] }, cadastroFma(), AGORA).bloqueio).toMatch(/não tem itens/);
  });

  it('não altera o payload original (o registro da nota rejeitada fica intacto até o envio dar certo)', () => {
    const original = payloadFma();
    prepararReenvio(original, cadastroFma({ inscricaoEstadual: '206123456110', indicadorIE: 1 }), AGORA);
    expect(original.inscricao_estadual_destinatario).toBeNull();
    expect(original.data_emissao).toBe('2026-12-07T22:05:00.000Z');
  });

  it('documento que virou CPF: a chave de CNPJ não sobra no payload', () => {
    const r = prepararReenvio(payloadFma(), cadastroFma({ cnpjCpf: '123.456.789-09' }), AGORA);
    expect('cnpj_destinatario' in r.payload).toBe(false);
    expect(r.payload.cpf_destinatario).toBe('12345678909');
  });
});

describe('hojeSaoPaulo', () => {
  it('usa o fuso de São Paulo, não UTC (01h UTC ainda é o dia anterior em SP)', () => {
    expect(hojeSaoPaulo(new Date('2026-12-09T01:30:00.000Z'))).toBe('2026-12-08');
  });
});
