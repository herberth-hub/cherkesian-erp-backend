import { NfEntradaEquipeService } from './nf-entrada.service';
import { lerAprovacao } from './email/regras';

/**
 * Entrada de NF de fornecedor pela Bia: banco FALSO e SEFAZ FALSA.
 * Regra do Herberth: só lança com a resposta dele dizendo se está pago e a forma.
 */
function comDv(base43: string): string {
  let soma = 0;
  let peso = 2;
  for (let i = 42; i >= 0; i--) { soma += Number(base43[i]) * peso; peso = peso === 9 ? 2 : peso + 1; }
  const r = soma % 11;
  return base43 + String(r < 2 ? 0 : 11 - r);
}
const CHAVE = comDv('3526121122233300018155001000004321100000001');
const NOSSO = '99888777000166';
const FORN = '11222333000181';
const DUAS = '<dup><nDup>001</nDup><dVenc>2027-01-10</dVenc><vDup>750.00</vDup></dup><dup><nDup>002</nDup><dVenc>2027-02-10</dVenc><vDup>750.00</vDup></dup>';
const xml = (dups = DUAS) =>
  `<?xml version="1.0"?><nfeProc><NFe><infNFe Id="NFe${CHAVE}" versao="4.00"><ide><serie>1</serie><nNF>4321</nNF><dhEmi>2026-12-10T10:00:00-03:00</dhEmi><tpNF>1</tpNF></ide>
  <emit><CNPJ>${FORN}</CNPJ><xNome>Malhas Teste</xNome></emit><dest><CNPJ>${NOSSO}</CNPJ></dest>
  <det nItem="1"><prod><cProd>PIQ-01</cProd><xProd>Malha piquet branca</xProd><NCM>60063200</NCM><uCom>KG</uCom><qCom>50.0000</qCom><vUnCom>30.0000</vUnCom><vProd>1500.00</vProd></prod></det>
  <total><ICMSTot><vNF>1500.00</vNF></ICMSTot></total><cobr>${dups}</cobr></infNFe></NFe></nfeProc>`;

const USER = { sub: 1, usuario: 'admin', empresaId: 1 } as never;

function montar(opts: { contas?: number[]; jaTem?: boolean } = {}) {
  const acoes: Array<Record<string, unknown>> = [];
  const criadas: Array<Record<string, unknown>> = [];
  const prisma = {
    filial: { findMany: jest.fn(async () => [{ id: 3, cnpj: NOSSO }]) },
    empresa: { findUnique: jest.fn(async () => ({ cnpj: NOSSO })) },
    notaEntrada: { findUnique: jest.fn(async () => (opts.jaTem ? { id: 9 } : null)) },
    contaPagar: { findMany: jest.fn(async () => (opts.contas ?? []).map((id) => ({ id }))) },
    equipeEmailAcao: {
      updateMany: jest.fn(async () => ({ count: 0 })),
      findUnique: jest.fn(async () => null),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => { acoes.push(data); return data; }),
    },
  };
  const notas = {
    sefazListar: jest.fn(async () => ({ ok: true, notas: [
      { chave: CHAVE, numero: '4321', emitente: 'Malhas Teste', valor: 1500, data: '2026-12-10', situacao: 'autorizada', importada: false },
      { chave: 'x', numero: '10', emitente: 'Outra', valor: 9, data: null, situacao: 'autorizada', importada: true },
    ] })),
    xmlRecebida: jest.fn(async () => xml()),
    extrairItensXml: jest.fn(() => [{ codigo: 'PIQ-01', descricao: 'Malha piquet branca', ncm: '60063200', quantidade: 50, unidade: 'KG', valorUnit: 30 }]),
    create: jest.fn(async (dto: Record<string, unknown>) => { criadas.push(dto); return { numero: dto.numero, ocsBaixadas: [], pedidosLiberados: [] }; }),
  };
  const svc = new NfEntradaEquipeService(prisma as never, notas as never);
  return { svc, prisma, notas, acoes, criadas };
}

describe('Bia: entrada de NF de fornecedor', () => {
  it('lê a resposta do Herberth: pago/a pagar, forma, vencimento e "sem estoque"', () => {
    expect(lerAprovacao('ENTRADA NF 123456 PAGO PIX Itaú')).toEqual({ tipo: 'entrada_nf', codigo: '123456', pago: true, forma: 'PIX Itaú', vencimento: null, semEstoque: false });
    expect(lerAprovacao('entrada nf 123456 já paga cartão')).toMatchObject({ pago: true, forma: 'cartão' });
    expect(lerAprovacao('Entrada da NF 123456 a pagar boleto 20/01/2027 sem estoque')).toEqual({ tipo: 'entrada_nf', codigo: '123456', pago: false, forma: 'boleto', vencimento: '2027-01-20', semEstoque: true });
    expect(lerAprovacao('ENTRADA NF 123456')).toBeNull(); // sem dizer se pagou não vale
    expect(lerAprovacao('INCLUIR CONTA 123456')).toEqual({ tipo: 'incluir_conta', codigo: '123456' });
  });

  it('preparar pelo número: acha a chave na SEFAZ, guarda o código e NÃO lança nada', async () => {
    const { svc, notas, acoes, criadas } = montar();
    const r = await svc.preparar(1, { numero: '4321' }, 'chat-1');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(notas.xmlRecebida).toHaveBeenCalledWith(1, CHAVE);
    expect(acoes[0]).toMatchObject({ tipo: 'entrada_nf', vistoId: 0, chatId: 'chat-1', codigo: r.codigo });
    expect(r.resumo).toContain('NF 4321');
    expect(r.comoConfirmar).toContain(`ENTRADA NF ${r.codigo} PAGO`);
    expect(r.comoConfirmar).toContain(`ENTRADA NF ${r.codigo} A PAGAR`);
    expect(criadas).toHaveLength(0);
  });

  it('recusa NF já lançada e NF de outro destinatário', async () => {
    expect(await montar({ jaTem: true }).svc.preparar(1, { xml: xml() }, 'c')).toMatchObject({ ok: false, erro: expect.stringMatching(/já teve entrada/) });
    const outro = montar();
    outro.prisma.filial.findMany.mockResolvedValue([{ id: 3, cnpj: '00000000000191' }]);
    outro.prisma.empresa.findUnique.mockResolvedValue({ cnpj: '00000000000191' });
    expect(await outro.svc.preparar(1, { xml: xml() }, 'c')).toMatchObject({ ok: false, erro: expect.stringMatching(/não é para nós/) });
  });

  it('PAGO PIX: lança estoque + títulos das duplicatas já quitados, com a forma registrada', async () => {
    const { svc, acoes, criadas } = montar();
    await svc.preparar(1, { xml: xml() }, 'c');
    const ap = lerAprovacao(`ENTRADA NF ${acoes[0].codigo} PAGO PIX Itaú`) as never;
    const msg = await svc.executar(acoes[0].dados, USER, ap);
    expect(criadas[0]).toMatchObject({
      numero: '4321', chave: CHAVE, filialId: 3, lancarEstoque: true, gerarContaPagar: true, pago: true, bancoPagto: 'PIX Itaú',
      parcelas: [{ vencimento: '2027-01-10', valor: 750 }, { vencimento: '2027-02-10', valor: 750 }],
    });
    expect(String(criadas[0].obs)).toContain('JÁ PAGO · PIX Itaú');
    expect(msg).toContain('JÁ QUITADO');
  });

  it('A PAGAR sem duplicata: sem vencimento pede a data e não lança; com data, lança em aberto', async () => {
    const { svc, acoes, criadas } = montar();
    await svc.preparar(1, { xml: xml('') }, 'c');
    const semData = lerAprovacao(`ENTRADA NF ${acoes[0].codigo} A PAGAR BOLETO`) as never;
    expect(svc.falta(acoes[0].dados, semData)).toMatch(/diga a data/);
    await expect(svc.executar(acoes[0].dados, USER, semData)).rejects.toThrow(/diga a data/);
    expect(criadas).toHaveLength(0);
    const semForma = lerAprovacao(`ENTRADA NF ${acoes[0].codigo} PAGO`) as never;
    expect(svc.falta(acoes[0].dados, semForma)).toMatch(/forma de pagamento/);
    await svc.executar(acoes[0].dados, USER, lerAprovacao(`ENTRADA NF ${acoes[0].codigo} A PAGAR BOLETO 20/01/2027`) as never);
    expect(criadas[0]).toMatchObject({ gerarContaPagar: true, vencimento: '2027-01-20' });
    expect(criadas[0].pago).toBeUndefined();
  });

  it('título que já veio pelo e-mail: dá entrada sem gerar outro', async () => {
    const { svc, acoes, criadas } = montar({ contas: [77] });
    const r = await svc.preparar(1, { xml: xml() }, 'c');
    if (r.ok) expect(r.resumo).toContain('JÁ está no contas a pagar');
    const msg = await svc.executar(acoes[0].dados, USER, lerAprovacao(`ENTRADA NF ${acoes[0].codigo} PAGO PIX`) as never);
    expect(criadas[0]).toMatchObject({ gerarContaPagar: false });
    expect(criadas[0].pago).toBeUndefined();
    expect(msg).toContain('não dupliquei');
  });

  it('pendentes: só as que ainda não tiveram entrada', async () => {
    const r = await montar().svc.pendentes(1);
    expect(r).toMatchObject({ quantidade: 1, notas: [{ numero: '4321', chave: CHAVE }] });
  });
});
