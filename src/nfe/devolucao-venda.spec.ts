/**
 * NF de entrada de DEVOLUÇÃO DE VENDA (anulação).
 *
 * Nasceu da NF 1/002778 (Consigaz, set/2026): saiu para o CNPJ da matriz de
 * Paulínia em vez da unidade de Barueri. Passou das 24h, então não cabia
 * cancelamento, e CC-e não troca destinatário.
 */
import { NfeService } from './nfe.service';

const CHAVE = '35260945704956000102550010000027781872361850';

const NOTA_OK = {
  id: 179,
  empresaId: 1,
  filialId: 3,
  pedidoId: 193,
  numero: '1/002778',
  tipo: 'venda',
  status: 'autorizada',
  chave: 'NFe' + CHAVE,
  valor: 550.06,
  payloadJson: {
    uf_destinatario: 'SP',
    nome_destinatario: 'CONSIGAZ-DISTRIBUIDORA DE GAS LTDA',
    cnpj_destinatario: '01597589000110',
    inscricao_estadual_destinatario: '513032959117',
    municipio_destinatario: 'PAULINIA',
    items: [{ numero_item: 1, cfop: '5101', descricao: 'Calca', valor_bruto: 461.4, icms_valor: 83.05, icms_aliquota: 18, icms_situacao_tributaria: '00', pis_valor: 6.24, cofins_valor: 28.75 }],
  },
};
const FILIAL = { id: 3, cnpj: '45704956000102', uf: 'SP', nfeSerie: '1', nfeProximoNumero: 2811, regimeTributario: 'lucro_real' };

function servico(nota: Record<string, unknown> | null, devolucaoExistente: Record<string, unknown> | Array<Record<string, unknown>> | null = null) {
  const anteriores = devolucaoExistente == null ? [] : Array.isArray(devolucaoExistente) ? devolucaoExistente : [devolucaoExistente];
  const prisma = {
    notaFiscal: {
      findUnique: () => Promise.resolve(nota),
      findMany: () => Promise.resolve(anteriores),
    },
    filial: { findUnique: () => Promise.resolve(FILIAL) },
  };
  return new NfeService(prisma as never, { get: () => undefined } as never, {} as never);
}
const emitir = (s: NfeService, dto: Record<string, unknown> = {}) =>
  s.emitirDevolucaoVenda({ notaFiscalId: 179, simular: true, ...dto }, 1, 'herberth') as Promise<Record<string, unknown>>;

describe('devolução de venda (anulação)', () => {
  it('monta a entrada espelhando os tributos e só trocando o CFOP', async () => {
    const r = await emitir(servico(NOTA_OK));
    const pay = r.payloadPreview as Record<string, unknown>;
    expect(r.status).toBe('rascunho');
    expect(pay.tipo_documento).toBe(0); // ENTRADA
    expect(pay.finalidade_emissao).toBe(4); // devolução
    expect(pay.notas_referenciadas).toEqual([{ chave_nfe: CHAVE }]);
    const it = (pay.items as Array<Record<string, unknown>>)[0];
    expect(it.cfop).toBe('1202'); // virou entrada
    expect(it.icms_valor).toBe(83.05); // tributo espelhado, não recalculado
    expect(it.cofins_valor).toBe(28.75);
    expect(r.valorTotal).toBe(550.06);
    // o destinatário continua sendo quem recebeu a nota errada
    expect(pay.cnpj_destinatario).toBe('01597589000110');
  });

  it('usa 2202 quando o destinatário é de outro estado', async () => {
    const fora = { ...NOTA_OK, payloadJson: { ...NOTA_OK.payloadJson, uf_destinatario: 'MG' } };
    expect((await emitir(servico(fora))).cfop).toBe('2202');
  });

  it('respeita o CFOP informado pela contabilidade', async () => {
    expect((await emitir(servico(NOTA_OK), { cfop: '1949' })).cfop).toBe('1949');
  });

  it('recusa nota não autorizada', async () => {
    await expect(emitir(servico({ ...NOTA_OK, status: 'cancelada' }))).rejects.toThrow(/autorizada/i);
  });

  it('recusa nota que não é de venda', async () => {
    await expect(emitir(servico({ ...NOTA_OK, tipo: 'remessa' }))).rejects.toThrow(/VENDA/);
  });

  it('recusa nota sem chave de acesso', async () => {
    await expect(emitir(servico({ ...NOTA_OK, chave: null }))).rejects.toThrow(/chave de acesso/i);
  });

  it('recusa nota sem itens gravados', async () => {
    await expect(emitir(servico({ ...NOTA_OK, payloadJson: { uf_destinatario: 'SP' } }))).rejects.toThrow(/itens gravados/i);
  });

  it('não devolve duas vezes a mesma nota', async () => {
    await expect(emitir(servico(NOTA_OK, { numero: '1/002811' }))).rejects.toThrow(/já foi devolvida/i);
  });

  it('a anulação mantém o texto de destinatário incorreto', async () => {
    const r = await emitir(servico(NOTA_OK));
    expect(String((r.payloadPreview as Record<string, unknown>).informacoes_adicionais_contribuinte)).toMatch(/destinatario incorretos/);
  });
});

/**
 * Devolução de MERCADORIA (parcial) — caso da NF 1/002832 (Sanepav, dez/2026):
 * das 79 calças, voltaram 22 P (de 30) e as 49 GG.
 */
describe('devolução de venda com retorno de mercadoria (parcial)', () => {
  const calca = (desc: string, q: number) => ({
    cfop: '5101', codigo_produto: 'PRD-CAL-0018', descricao: desc, codigo_ncm: '61091000',
    quantidade_comercial: q, quantidade_tributavel: q, valor_unitario_comercial: 48, valor_unitario_tributavel: 48,
    valor_bruto: 48 * q, icms_origem: 0, icms_situacao_tributaria: '00', icms_modalidade_base_calculo: 3,
    icms_base_calculo: 48 * q, icms_aliquota: 18, icms_valor: Math.round(48 * q * 18) / 100,
    pis_base_calculo: Math.round(48 * q * 82) / 100, pis_aliquota_porcentual: 1.65, pis_valor: Math.round(48 * q * 0.82 * 1.65) / 100,
    cofins_base_calculo: Math.round(48 * q * 82) / 100, cofins_aliquota_porcentual: 7.6, cofins_valor: Math.round(48 * q * 0.82 * 7.6) / 100,
    ibs_cbs_base_calculo: 48 * q, cbs_aliquota: 0.9, cbs_valor: Math.round(48 * q * 0.9) / 100,
    ibs_uf_aliquota: 0.1, ibs_uf_valor: Math.round(48 * q * 0.1) / 100, ibs_mun_aliquota: 0, ibs_mun_valor: 0,
    ibs_valor_total: Math.round(48 * q * 0.1) / 100,
  });
  const camiseta = { cfop: '5101', codigo_produto: 'PRD-CAM-0085', descricao: 'CAMISETA', quantidade_comercial: 100, valor_unitario_comercial: 43, valor_bruto: 4300, icms_base_calculo: 4300, icms_aliquota: 18, icms_valor: 774 };
  const NF2832 = {
    ...NOTA_OK, id: 222, numero: '1/002832', valor: 4300 + 1440 + 2352,
    payloadJson: { uf_destinatario: 'SP', nome_destinatario: 'SANEPAV', items: [camiseta, calca('CALCA | TAM P', 30), calca('CALCA | TAM GG', 49)] },
  };
  const devolver = (s: NfeService, itens: Array<{ numeroItem: number; quantidade: number }>, extra: Record<string, unknown> = {}) =>
    emitir(s, { notaFiscalId: 222, modo: 'devolucao', itens, ...extra });

  it('devolve só as linhas e quantidades pedidas, com tributos proporcionais', async () => {
    const r = await devolver(servico(NF2832), [{ numeroItem: 2, quantidade: 22 }, { numeroItem: 3, quantidade: 49 }]);
    const pay = r.payloadPreview as Record<string, unknown>;
    const its = pay.items as Array<Record<string, number | string>>;
    expect(r.parcial).toBe(true);
    expect(r.cfop).toBe('1202');
    expect(its).toHaveLength(2);
    expect(its[0]).toMatchObject({ numero_item: 1, cfop: '1202', quantidade_comercial: 22, quantidade_tributavel: 22, valor_unitario_comercial: 48, valor_bruto: 1056, icms_base_calculo: 1056, icms_valor: 190.08, icms_aliquota: 18 });
    expect(its[0].pis_base_calculo).toBe(865.92);
    expect(its[0].pis_valor).toBe(14.29);
    expect(its[0].cofins_valor).toBe(65.81);
    expect(its[0].cbs_valor).toBe(9.5);
    expect(its[0].ibs_uf_valor).toBe(1.06);
    expect(its[0].ibs_valor_total).toBe(1.06);
    expect(its[0].icms_modalidade_base_calculo).toBe(3); // código, não valor
    expect(its[1]).toMatchObject({ numero_item: 2, quantidade_comercial: 49, valor_bruto: 2352, icms_valor: 423.36 });
    expect(r.valorTotal).toBe(3408);
    expect(pay.valor_total).toBe(3408);
    expect(pay.tipo_documento).toBe(0);
    expect(pay.finalidade_emissao).toBe(4);
    expect(pay.notas_referenciadas).toEqual([{ chave_nfe: CHAVE }]);
    const obs = String(pay.informacoes_adicionais_contribuinte);
    expect(obs).toMatch(/Devolucao parcial de mercadoria referente a NF 1\/002832/);
    expect(obs).not.toMatch(/destinatario incorretos/);
  });

  it('recusa devolver mais do que foi vendido', async () => {
    await expect(devolver(servico(NF2832), [{ numeroItem: 2, quantidade: 31 }])).rejects.toThrow(/só 30 de 30/);
  });

  it('desconta o que já voltou em devolução anterior', async () => {
    const anterior = { numero: '1/002912', payloadJson: { items: [{ ...calca('CALCA | TAM P', 30), quantidade_comercial: 22 }] } };
    const s = servico(NF2832, anterior);
    await expect(devolver(s, [{ numeroItem: 2, quantidade: 9 }])).rejects.toThrow(/só 8 de 30.*22 já devolvidas/);
    const r = await devolver(s, [{ numeroItem: 2, quantidade: 8 }]);
    expect(r.valorTotal).toBe(384);
    expect(r.parcial).toBe(true);
  });

  it('anulação total fica bloqueada depois de uma devolução parcial', async () => {
    const anterior = { numero: '1/002912', payloadJson: { items: [] } };
    await expect(emitir(servico(NF2832, anterior), { notaFiscalId: 222 })).rejects.toThrow(/já foi devolvida/);
  });

  it('recusa item que não existe na nota', async () => {
    await expect(devolver(servico(NF2832), [{ numeroItem: 9, quantidade: 1 }])).rejects.toThrow(/não tem o item 9/);
  });

  it('modo devolução sem itens devolve tudo o que ainda não voltou', async () => {
    const r = await devolver(servico(NF2832), []);
    expect(r.valorTotal).toBe(8092);
    expect(r.parcial).toBe(false);
    expect(String((r.payloadPreview as Record<string, unknown>).informacoes_adicionais_contribuinte)).toMatch(/^Devolucao de mercadoria/);
  });
});
