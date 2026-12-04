/**
 * EXPORTAÇÃO GERENCIAL — uma linha por lançamento, sem consolidar.
 *
 * Gera uma pasta de CSVs para a implantação de inteligência financeira e custo
 * industrial: vendas, compras, estoque, produção, facção, financeiro e cadastros,
 * sempre com a FILIAL (CNPJ) na linha, porque o resultado é apurado por CNPJ.
 *
 * Uso:
 *   node -r dotenv/config scripts/export-gerencial.js \
 *        [--de=2025-01-01] [--ate=2026-11-30] [--saida=<pasta>]
 *
 * Formato (pensado para abrir no Excel pt-BR sem mexer em nada):
 *   separador ";"  ·  decimal com vírgula  ·  UTF-8 com BOM
 *   datas em DD/MM/AAAA + uma coluna `ano_mes` (AAAA-MM) para pivotar
 *
 * O que NÃO sai daqui: token do Focus, dados bancários, imagens, anexos e
 * campos de arquivo. Exportação gerencial não carrega credencial.
 */
const fs = require('fs');
const path = require('path');
const { PrismaClient, Prisma } = require('@prisma/client');

const prisma = new PrismaClient();
const arg = (n, padrao) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : padrao;
};
const DE = new Date(arg('de', '2025-01-01') + 'T00:00:00.000Z');
const ATE = new Date(arg('ate', '2026-11-30') + 'T23:59:59.999Z');
const SAIDA = arg('saida', path.join(process.cwd(), 'export-gerencial'));

// ---------------------------------------------------------------- formatação
const SEP = ';';
/** Campos que nunca saem: segredo, binário ou anexo. */
const PROIBIDOS = /^(focusToken|apiClientId|dadosBancarios|logo|foto|arquivoModelagem|fichaCliente|mapaDtf|logosVetor|logoVetor|payloadJson|ocArquivo|boleto$|boletoNome|canhotoImg|catalogo|pixChave|senha)/i;

const fmtData = (v) => (v ? new Date(v).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '');
const anoMes = (v) => (v ? new Date(v).toISOString().slice(0, 7) : '');
const fmtNum = (v) => (v == null ? '' : String(v).replace('.', ','));

/** Grade {"P":14,"M":10} vira "P:14|M:10" — cabe numa célula e não quebra o CSV. */
function fmtJson(v) {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return v.length ? `[${v.length} item(ns)]` : '';
  const ks = Object.keys(v);
  const simples = ks.every((k) => ['string', 'number', 'boolean'].includes(typeof v[k]));
  if (simples && ks.length <= 30) return ks.map((k) => `${k}:${v[k]}`).join('|');
  return `{${ks.length} campo(s)}`;
}

function celula(v) {
  if (v == null) return '';
  if (v instanceof Date) return fmtData(v);
  if (v instanceof Prisma.Decimal) return fmtNum(v.toFixed(2));
  if (typeof v === 'number') return fmtNum(v);
  if (typeof v === 'boolean') return v ? 'sim' : 'não';
  if (typeof v === 'object') return fmtJson(v);
  // Texto: tira quebra de linha e o próprio separador, senão desalinha a planilha.
  return String(v).replace(/[\r\n]+/g, ' ').replace(/;/g, ',').trim();
}

let totalLinhas = 0;
const resumo = [];
/**
 * Lançamento SEM data não pode sumir do relatório.
 *
 * 153 das 315 OPs não têm data de início; 75 das 81 ordens de compra não têm
 * nenhuma data. Filtrar só por intervalo apagaria metade da produção da base
 * gerencial sem ninguém perceber. Então: sem data entra, com data fora do
 * período sai — e a coluna `sem_data` marca quem entrou por esta porta.
 */
const dentroOuSemData = (d) => !d || (new Date(d) >= DE && new Date(d) <= ATE);
/** O campo aceita null? Num campo obrigatório o Prisma RECUSA `{campo: null}`. */
const aceitaNulo = (modelo, campo) => {
  const md = Prisma.dmmf.datamodel.models.find((m) => m.name === modelo);
  const f = md && md.fields.find((x) => x.name === campo);
  return !!f && !f.isRequired;
};
const janela = (modelo, campo) => (aceitaNulo(modelo, campo)
  ? { OR: [{ [campo]: { gte: DE, lte: ATE } }, { [campo]: null }] }
  : { [campo]: { gte: DE, lte: ATE } });
function gravarCsv(arquivo, linhas, descricao) {
  const destino = path.join(SAIDA, arquivo);
  if (!linhas.length) {
    fs.writeFileSync(destino, '﻿(sem registros no período)\n', 'utf8');
    resumo.push({ arquivo, linhas: 0, descricao });
    console.log(`  ${arquivo.padEnd(34)} vazio`);
    return;
  }
  const cols = [...new Set(linhas.flatMap((l) => Object.keys(l)))];
  const corpo = [cols.join(SEP), ...linhas.map((l) => cols.map((c) => celula(l[c])).join(SEP))].join('\r\n');
  fs.writeFileSync(destino, '﻿' + corpo + '\r\n', 'utf8');
  totalLinhas += linhas.length;
  const semData = linhas.filter((l) => l.sem_data === 'SIM').length;
  resumo.push({ arquivo, linhas: linhas.length, descricao, semData });
  console.log(`  ${arquivo.padEnd(34)} ${String(linhas.length).padStart(6)} linha(s)`
    + (semData ? `  (${semData} sem data)` : ''));
}

/** Dump cru de um modelo: todos os campos escalares, sem os proibidos. */
async function dumpCru(modelo, arquivo, descricao, campoData) {
  const md = Prisma.dmmf.datamodel.models.find((m) => m.name === modelo);
  const campos = md.fields
    .filter((f) => (f.kind === 'scalar' || f.kind === 'enum') && !PROIBIDOS.test(f.name))
    .map((f) => f.name);
  const select = Object.fromEntries(campos.map((c) => [c, true]));
  const where = campoData ? janela(modelo, campoData) : {};
  const dados = await prisma[modelo.charAt(0).toLowerCase() + modelo.slice(1)]
    .findMany({ where, select, orderBy: { id: 'asc' } });
  const linhas = dados.map((d) => {
    const l = {};
    for (const c of campos) l[c] = d[c];
    if (campoData) { l.ano_mes = anoMes(d[campoData]); l.sem_data = d[campoData] ? '' : 'SIM'; }
    return l;
  });
  gravarCsv(arquivo, linhas, descricao);
}

// ------------------------------------------------------------------ execução
(async () => {
  fs.mkdirSync(SAIDA, { recursive: true });
  console.log(`Período: ${fmtData(DE)} a ${fmtData(ATE)}`);
  console.log(`Saída:   ${SAIDA}\n`);

  // Mapas de apoio (as tabelas são pequenas; carrega tudo uma vez).
  const [filiais, clientes, fornecedores, produtos, materiais, pedidos] = await Promise.all([
    prisma.filial.findMany({ select: { id: true, nome: true, cnpj: true, regimeTributario: true } }),
    prisma.cliente.findMany({ select: { id: true, nome: true, fantasia: true, cnpjCpf: true, cidadeUf: true, segmento: true, representante: true } }),
    prisma.fornecedor.findMany({ select: { id: true, nome: true, cnpjCpf: true, tipo: true, faccao: true, cidadeUf: true } }),
    prisma.produto.findMany({ select: { id: true, codigo: true, descricao: true, categoria: true, tipo: true, clienteId: true, precoBase: true, custo: true, custoFaccao: true, ncm: true, grupo: true } }),
    prisma.material.findMany({ select: { id: true, codigo: true, descricao: true, categoria: true, familia: true, unidade: true, custo: true, cor: true, composicao: true } }),
    prisma.pedido.findMany({ select: { id: true, numero: true, clienteId: true, filialId: true, data: true, etapa: true, formaPagamento: true, comissaoRepresentante: true, bonificacao: true, ordemCompraCliente: true } }),
  ]);
  const mFil = new Map(filiais.map((x) => [x.id, x]));
  const mCli = new Map(clientes.map((x) => [x.id, x]));
  const mFor = new Map(fornecedores.map((x) => [x.id, x]));
  const mPro = new Map(produtos.map((x) => [x.id, x]));
  const mMat = new Map(materiais.map((x) => [x.id, x]));
  const mPed = new Map(pedidos.map((x) => [x.id, x]));
  const filNome = (id) => (id && mFil.get(id) ? mFil.get(id).nome : '');
  const filCnpj = (id) => (id && mFil.get(id) ? mFil.get(id).cnpj : '');

  // ============================================================ 1. VENDAS
  console.log('1. VENDAS E FATURAMENTO');
  const itens = await prisma.pedidoItem.findMany({ orderBy: { id: 'asc' } });
  gravarCsv('01_vendas_itens.csv', itens.filter((i) => dentroOuSemData(mPed.get(i.pedidoId)?.data)).map((i) => {
    const pd = mPed.get(i.pedidoId) || {};
    const cl = mCli.get(pd.clienteId) || {};
    const pr = mPro.get(i.produtoId) || {};
    const qtd = Number(i.quantidade) || 0;
    const unit = Number(i.valorUnit) || 0;
    return {
      pedido_id: i.pedidoId, pedido: pd.numero, data: pd.data, ano_mes: anoMes(pd.data), etapa: pd.etapa,
      filial: filNome(pd.filialId), filial_cnpj: filCnpj(pd.filialId),
      cliente_id: pd.clienteId, cliente: cl.nome, cliente_cnpj: cl.cnpjCpf, cliente_cidade_uf: cl.cidadeUf,
      segmento: cl.segmento, vendedor: pd.comissaoRepresentante || cl.representante || '',
      produto_id: i.produtoId, produto_codigo: pr.codigo, produto: i.descricao,
      categoria: pr.categoria, grupo: pr.grupo, ncm: pr.ncm,
      // fabricacao propria x revenda x servico: e o campo `tipo` do produto
      tipo_produto: pr.tipo || '', cor: i.cor, grade: i.grade,
      quantidade: qtd, quantidade_expedida: i.quantidadeExpedida,
      preco_unitario: unit.toFixed(2), valor_total: (qtd * unit).toFixed(2),
      custo_unit_ficha: pr.custo == null ? '' : Number(pr.custo).toFixed(2),
      custo_faccao_unit: pr.custoFaccao == null ? '' : Number(pr.custoFaccao).toFixed(2),
      preco_tabela: pr.precoBase == null ? '' : Number(pr.precoBase).toFixed(2),
      // "desconto" nao e campo do sistema: e a diferenca entre tabela e praticado
      diferenca_vs_tabela: pr.precoBase == null ? '' : (unit - Number(pr.precoBase)).toFixed(2),
      bonificacao: pd.bonificacao, oc_cliente: pd.ordemCompraCliente, forma_pagamento: pd.formaPagamento,
    };
  }), 'Uma linha por ITEM de pedido: cliente, produto, quantidade, preço praticado, preço de tabela e custo de ficha.');

  await dumpCru('Pedido', '01_vendas_pedidos.csv', 'Cabeçalho dos pedidos (um por pedido).', 'data');

  const nfs = await prisma.notaFiscal.findMany({ where: janela('NotaFiscal', 'emitidaEm'), orderBy: { id: 'asc' } });
  gravarCsv('01_notas_fiscais_saida.csv', nfs.map((n) => {
    const pd = mPed.get(n.pedidoId) || {};
    const cl = mCli.get(pd.clienteId) || {};
    return {
      nf_id: n.id, numero: n.numero, serie: n.serie, chave: n.chave, status: n.status,
      emitida_em: n.emitidaEm, ano_mes: anoMes(n.emitidaEm), sem_data: n.emitidaEm ? '' : 'SIM', tipo: n.tipo, cfop: n.cfop, natureza: n.natureza,
      filial: filNome(n.filialId), filial_cnpj: filCnpj(n.filialId),
      pedido: pd.numero || '', cliente: cl.nome || '', cliente_cnpj: cl.cnpjCpf || '',
      fornecedor_faccao: n.fornecedorId && mFor.get(n.fornecedorId) ? mFor.get(n.fornecedorId).nome : '',
      valor_total: n.valor, valor_produtos: n.valorProdutos, base_icms: n.baseIcms, valor_icms: n.valorIcms,
      valor_pis: n.valorPis, valor_cofins: n.valorCofins, valor_ipi: n.valorIpi,
      nota_referenciada: n.notaRefId || '', retorno_faccao: n.retornoNf, retornada_em: n.retornadaEm,
      motivo_cancelamento: n.motivo || '', emitida_por: n.emitidaPor,
    };
  }), 'Notas fiscais de SAÍDA. `tipo`, `nota_referenciada` e `retorno_faccao` identificam devolução/retorno.');

  await dumpCru('Comissao', '01_comissoes.csv', 'Comissão por pedido e vendedor (sem data própria — casa pelo pedido).');
  await dumpCru('Contrato', '01_contratos.csv', 'Contratos de preço fixo por cliente.');
  await dumpCru('ContratoItem', '01_contratos_itens.csv', 'Preço contratado por produto.');
  await dumpCru('Expedicao', '01_expedicoes.csv', 'Expedições (remessas físicas).', 'data');

  // ============================================================ 2. COMPRAS
  console.log('\n2. COMPRAS E FORNECEDORES');
  const nei = await prisma.notaEntradaItem.findMany({ orderBy: { id: 'asc' } });
  const nents = await prisma.notaEntrada.findMany({ orderBy: { id: 'asc' } });
  const mNe = new Map(nents.map((x) => [x.id, x]));
  gravarCsv('02_compras_itens.csv', nei.filter((i) => dentroOuSemData(mNe.get(i.notaEntradaId)?.emitidaEm)).map((i) => {
    const ne = mNe.get(i.notaEntradaId) || {};
    const fo = mFor.get(ne.fornecedorId) || {};
    const mt = mMat.get(i.materialId) || {};
    const qtd = Number(i.quantidade) || 0;
    const unit = Number(i.valorUnit) || 0;
    return {
      nf_entrada: ne.numero, serie: ne.serie, emitida_em: ne.emitidaEm, ano_mes: anoMes(ne.emitidaEm), sem_data: ne.emitidaEm ? '' : 'SIM',
      filial: filNome(ne.filialId), filial_cnpj: filCnpj(ne.filialId),
      fornecedor_id: ne.fornecedorId, fornecedor: fo.nome || ne.nomeEmitente, fornecedor_cnpj: fo.cnpjCpf || ne.cnpjEmitente,
      tipo_fornecedor: fo.tipo || '', eh_faccao: fo.faccao,
      material_id: i.materialId, material_codigo: mt.codigo || '', material: i.descricao,
      familia: mt.familia || '', categoria_material: mt.categoria || '', cor: mt.cor || '', composicao: mt.composicao || '',
      produto_id: i.produtoId || '', codigo_fornecedor: i.codigoFornecedor, ncm: i.ncm,
      quantidade: qtd, unidade: i.unidade, preco_unitario: unit.toFixed(2), valor_total: (qtd * unit).toFixed(2),
      lancada_estoque: ne.lancadaEstoque, status_nota: ne.status, origem: ne.origem,
    };
  }), 'Uma linha por ITEM de nota de entrada: é daqui que sai o preço histórico de cada material.');

  await dumpCru('NotaEntrada', '02_notas_entrada.csv', 'Cabeçalho das notas de compra.', 'emitidaEm');
  const ocs = await prisma.ordemCompra.findMany({ orderBy: { id: 'asc' } });
  gravarCsv('02_ordens_compra.csv', ocs.filter((o) => dentroOuSemData(o.enviadaEm || o.compradaEm || o.previsao)).map((o) => {
    const fo = mFor.get(o.fornecedorId) || {};
    const mt = mMat.get(o.materialId) || {};
    return {
      oc: o.numero, status: o.status, situacao: o.situacao,
      enviada_em: o.enviadaEm, comprada_em: o.compradaEm, recebida_em: o.recebidaEm, paga_em: o.pagaEm,
      ano_mes: anoMes(o.enviadaEm || o.compradaEm), sem_data: (o.enviadaEm || o.compradaEm || o.previsao) ? '' : 'SIM', filial: filNome(o.filialId), filial_cnpj: filCnpj(o.filialId),
      fornecedor: fo.nome || '', fornecedor_cnpj: fo.cnpjCpf || '', eh_faccao: fo.faccao,
      material_codigo: mt.codigo || '', descricao: o.descricao || mt.descricao || '', familia: mt.familia || '',
      quantidade: o.quantidade, unidade: o.unidade, valor: o.valor,
      prazo_entrega_dias: o.prazoEntregaDias, previsao_entrega: o.previsaoEntrega, motivo: o.motivo,
    };
  }), 'Ordens de compra com datas de envio, compra, recebimento e pagamento.');
  await dumpCru('OrdemCompraItem', '02_ordens_compra_itens.csv', 'Itens das OCs com mais de um material.');

  // ============================================================ 3. ESTOQUE
  console.log('\n3. ESTOQUE');
  const un = await prisma.unidadeEstoque.findMany({ orderBy: { id: 'asc' } });
  gravarCsv('03_estoque_unidades.csv', un.map((u) => {
    const pr = mPro.get(u.produtoId) || {};
    const mt = mMat.get(u.materialId) || {};
    return {
      id: u.id, etiqueta: u.codigo, tipo: u.tipo, status: u.status,
      filial_empresa: u.empresaId, produto_codigo: pr.codigo || '', material_codigo: mt.codigo || '',
      descricao: u.descricao, cor: u.cor, tamanho: u.tamanho, quantidade: u.quantidade,
      custo_unit_ficha: pr.custo != null ? Number(pr.custo).toFixed(2) : (mt.custo != null ? Number(mt.custo).toFixed(2) : ''),
      origem: u.origem, localizacao: [u.coluna, u.andar, u.caixaMaster].filter(Boolean).join('/'),
      qualidade: u.qualidade, defeito: u.defeito, pedido_id: u.pedidoId, expedicao_id: u.expedicaoId,
      lote_entrada: u.loteEntrada, lote_fornecedor: u.loteFornecedor,
      criado_em: u.criadoEm, ano_mes_entrada: anoMes(u.criadoEm), saida_em: u.saidaEm, ano_mes_saida: anoMes(u.saidaEm),
    };
  }), 'ESTOQUE REAL: uma linha por ETIQUETA (peça/unidade). Entradas e saídas pelas datas. A tabela `Estoque` antiga está vazia.');

  await dumpCru('Material', '03_materiais_saldo.csv', 'Materiais com saldo e custo atuais (matéria-prima e aviamento).');
  await dumpCru('MovimentoMaterial', '03_movimento_materiais.csv', 'Entradas/saídas de material com saldo após cada lançamento.', 'criadoEm');
  await dumpCru('LoteTecido', '03_lotes_tecido.csv', 'Lotes de tecido recebidos (rastreabilidade).', 'criadoEm');
  await dumpCru('Retalho', '03_retalhos.csv', 'Sobras de tecido por peso — é o que existe de "perda/sobra" medida.', 'criadoEm');

  // ============================================================ 4. PRODUÇÃO
  console.log('\n4. PRODUÇÃO');
  const ops = await prisma.oP.findMany({ orderBy: { id: 'asc' } });
  gravarCsv('04_ordens_producao.csv', ops.filter((o) => dentroOuSemData(o.inicio)).map((o) => {
    const pd = mPed.get(o.pedidoId) || {};
    const cl = mCli.get(pd.clienteId) || {};
    const pr = mPro.get(o.produtoId) || {};
    const prog = Number(o.quantidade) || 0;
    const cort = Number(o.quantidadeCortada) || 0;
    const conc = Number(o.quantidadeConcluida) || 0;
    return {
      op: o.numero, status: o.status, setor_atual: o.setorAtual, progresso_pct: o.progresso,
      inicio: o.inicio, ano_mes: anoMes(o.inicio), sem_data: o.inicio ? '' : 'SIM', entrega_prevista: o.entregaPrev,
      filial: filNome(o.filialId), filial_cnpj: filCnpj(o.filialId),
      pedido: pd.numero || '', cliente: cl.nome || '',
      produto_codigo: pr.codigo || '', produto: pr.descricao || '', cor: o.cor,
      qtd_programada: prog, qtd_cortada: cort, qtd_concluida: conc,
      perda_corte: prog && cort ? (prog - cort) : '', diferenca_cortado_concluido: cort && conc ? (cort - conc) : '',
      grade_programada: o.gradeTamanhos, grade_cortada: o.gradeCortada, grade_concluida: o.gradeConcluida,
      corte_parcial: o.corteParcial, responsavel: o.responsavel, prioridade: o.prioridade,
      exige_piloto: o.piloto, piloto_liberado: o.pilotoLiberado, baixa_sem_etiqueta: o.baixaSemEtiqueta, baixa_motivo: o.baixaMotivo,
    };
  }), 'Ordens de produção: programado x cortado x concluído (a diferença é a perda de corte medida).');

  const cons = await prisma.consumo.findMany({ orderBy: { id: 'asc' } });
  gravarCsv('04_ficha_tecnica_consumo.csv', cons.map((c) => {
    const pr = mPro.get(c.produtoId) || {};
    const mt = mMat.get(c.materialId) || {};
    const q = Number(c.quantidade) || 0;
    const custo = Number(mt.custo) || 0;
    return {
      produto_codigo: pr.codigo || '', produto: pr.descricao || '', categoria: pr.categoria || '',
      parte: c.parte, familia: c.familia,
      material_codigo: mt.codigo || '', material: mt.descricao || '', material_categoria: mt.categoria || '',
      consumo_por_peca: q, unidade_consumo: c.unidade, unidade_compra: mt.unidade,
      custo_unit_material: custo.toFixed(2),
      custo_na_peca: c.unidade === mt.unidade ? (q * custo).toFixed(2) : '(converter m<->kg)',
      consumo_por_tamanho: c.porTamanho,
    };
  }), 'FICHA TÉCNICA (BOM): quanto de cada material entra em cada peça — base do custo real.');

  await dumpCru('Piloto', '04_pilotos.csv', 'Peças-piloto: solicitação, envio, tentativa e status (retrabalho de modelagem).', 'solicitacao');
  await dumpCru('Anomalia', '04_anomalias.csv', 'Anomalias/não conformidades (peças reprovadas e retrabalho).', 'criadoEm');

  // ============================================================ 5. FACÇÃO
  console.log('\n5. FACÇÕES E OFICINAS');
  gravarCsv('05_faccoes_cadastro.csv', fornecedores.filter((f) => f.faccao).map((f) => ({
    id: f.id, nome: f.nome, cnpj: f.cnpjCpf, tipo: f.tipo, cidade_uf: f.cidadeUf,
  })), 'Cadastro das oficinas externas (fornecedor marcado como facção).');

  const kits = await prisma.kit.findMany({ orderBy: { id: 'asc' } });
  gravarCsv('05_faccao_kits.csv', kits.filter((k) => dentroOuSemData(k.criadoEm)).map((k) => {
    const pd = mPed.get(k.pedidoId) || {};
    const custo = Number(k.custoMaoObra) || 0;
    const pecas = Number(k.pecasTotal) || 0;
    return {
      kit: k.codigo, status: k.status, criado_em: k.criadoEm, ano_mes: anoMes(k.criadoEm), sem_data: k.criadoEm ? '' : 'SIM',
      pedido: pd.numero || '', cliente: k.clienteNome, modelo: k.modelo, variante: k.variante, cor: k.cor,
      tamanho: k.tamanho, grade: k.grade, jogos: k.jogos, pecas_total: pecas,
      faccao_id: k.faccaoId, faccao: k.faccaoNome, operacao: k.operacaoFaccao,
      custo_mao_obra: custo.toFixed(2), custo_por_peca: pecas ? (custo / pecas).toFixed(2) : '',
      data_corte: k.dataCorte, expedido_em: k.expedidoEm, retornado_em: k.retornadoEm, qtd_retornada: k.qtdRetornada,
      dias_na_faccao: k.expedidoEm && k.retornadoEm ? Math.round((new Date(k.retornadoEm) - new Date(k.expedidoEm)) / 86400000) : '',
      nf_remessa: k.remessaNfNumero, nf_retorno: k.retornoNfNumero, lote_tecido: k.loteTecidoNf,
      ordem_producao: k.ordemProducao, enfesto: k.enfesto, mesa_corte: k.mesaCorte, operador_corte: k.operadorCorte,
    };
  }), 'Kits enviados à facção: peças, valor de mão de obra, dias fora e NFs de remessa/retorno.');

  await dumpCru('KitEvento', '05_faccao_eventos.csv', 'Trilha de eventos dos kits — é daqui que sai TEMPO de cada etapa.', 'criadoEm');

  // ============================================================ 6. FINANCEIRO
  console.log('\n6. FINANCEIRO');
  const pagar = await prisma.contaPagar.findMany({ where: janela('ContaPagar', 'vencimento'), orderBy: { id: 'asc' } });
  gravarCsv('06_contas_pagar.csv', pagar.map((t) => {
    const fo = mFor.get(t.fornecedorId) || {};
    return {
      id: t.id, categoria: t.categoria, referencia: t.referencia,
      filial: filNome(t.filialId), filial_cnpj: filCnpj(t.filialId),
      fornecedor: fo.nome || '', fornecedor_cnpj: fo.cnpjCpf || '', eh_faccao: fo.faccao ?? '',
      vencimento: t.vencimento, ano_mes_vencimento: anoMes(t.vencimento), sem_data: t.vencimento ? '' : 'SIM',
      pago_em: t.pagoEm, ano_mes_pagamento: anoMes(t.pagoEm),
      valor: t.valor, pago: t.pago, juros: t.juros, saldo: (Number(t.valor) - Number(t.pago)).toFixed(2),
      status: t.status, banco_pagamento: t.bancoPagto, recorrente_id: t.recorrenteId,
    };
  }), 'Contas a pagar: uma linha por título, com vencimento e data real do pagamento.');

  const receber = await prisma.contaReceber.findMany({ where: janela('ContaReceber', 'vencimento'), orderBy: { id: 'asc' } });
  gravarCsv('06_contas_receber.csv', receber.map((t) => {
    const cl = mCli.get(t.clienteId) || {};
    const pd = mPed.get(t.pedidoId) || {};
    const atraso = t.pagoEm ? Math.round((new Date(t.pagoEm) - new Date(t.vencimento)) / 86400000)
      : Math.round((Date.now() - new Date(t.vencimento)) / 86400000);
    return {
      id: t.id, documento_nf: t.documento, filial: filNome(t.filialId), filial_cnpj: filCnpj(t.filialId),
      cliente: cl.nome || '', cliente_cnpj: cl.cnpjCpf || '', segmento: cl.segmento || '', vendedor: cl.representante || '',
      pedido: pd.numero || '', vencimento: t.vencimento, ano_mes_vencimento: anoMes(t.vencimento), sem_data: t.vencimento ? '' : 'SIM',
      recebido_em: t.pagoEm, ano_mes_recebimento: anoMes(t.pagoEm),
      valor: t.valor, recebido: t.pago, juros: t.juros, saldo: (Number(t.valor) - Number(t.pago)).toFixed(2),
      status: t.status, dias_atraso: t.status === 'pago' ? Math.max(0, atraso) : atraso,
      inadimplente: t.status !== 'pago' && atraso > 0 ? 'sim' : 'não',
      cobrancas_enviadas: t.cobrancasEnviadas, forma_cobranca: t.formaCobranca,
    };
  }), 'Contas a receber: uma linha por título, com dias de atraso e marcação de inadimplência.');

  await dumpCru('ContaRecorrente', '06_contas_recorrentes.csv', 'Despesas fixas que geram título todo mês.');
  await dumpCru('ExtratoLancamento', '06_extrato_bancario.csv', 'Lançamentos de extrato importados (fluxo de caixa real).', 'data').catch(() => {});

  // ============================================================ 7. CADASTROS
  console.log('\n7. CADASTROS');
  await dumpCru('Empresa', '07_empresa.csv', 'Empresa.');
  await dumpCru('Filial', '07_filiais.csv', 'Filiais (CNPJs) — a chave de apuração por empresa.');
  await dumpCru('Cliente', '07_clientes.csv', 'Cadastro de clientes.');
  await dumpCru('ClienteUnidade', '07_clientes_unidades.csv', 'Unidades/filiais dos clientes.');
  await dumpCru('Fornecedor', '07_fornecedores.csv', 'Cadastro de fornecedores (inclui facções).');
  await dumpCru('Produto', '07_produtos.csv', 'Cadastro de produtos com código, preço, custo e dados fiscais.');
  await dumpCru('Transportadora', '07_transportadoras.csv', 'Transportadoras.');
  await dumpCru('ProdutoMedida', '07_produtos_medidas.csv', 'Tabela de medidas da ficha técnica.');

  // ================================================================= ÍNDICE
  const idx = [
    '# Exportação gerencial — Grupo Cherkesian',
    '',
    `Período dos lançamentos: **${fmtData(DE)} a ${fmtData(ATE)}**. Gerado em ${new Date().toLocaleString('pt-BR')}.`,
    '',
    '## Como abrir',
    '',
    'CSV com separador `;`, decimal com **vírgula** e UTF-8 com BOM — abre no Excel pt-BR com duplo clique.',
    'Em ferramenta de BI, configure: delimitador `;`, decimal `,`, encoding UTF-8.',
    '',
    'Toda linha de movimento traz **`filial`** e **`filial_cnpj`** (a apuração por CNPJ) e **`ano_mes`** (AAAA-MM) para pivotar.',
    '',
    '> **Lançamento sem data entra do mesmo jeito.** Boa parte dos registros antigos não tem',
    '> data preenchida (ordem de compra sem `enviada_em`, OP sem `inicio`). Filtrar só pelo',
    '> intervalo apagaria metade da produção, então eles vêm com `ano_mes` vazio e a coluna',
    '> **`sem_data` = SIM**. Ao pivotar por mês, esses caem num grupo em branco — não são erro',
    '> do arquivo, são cadastro incompleto no sistema.',
    '',
    '## Arquivos',
    '',
    '| Arquivo | Linhas | Sem data | O que é |',
    '|---|---:|---:|---|',
    ...resumo.map((r) => `| \`${r.arquivo}\` | ${r.linhas} | ${r.semData || ''} | ${r.descricao} |`),
    '',
    '## O que o sistema NÃO tem (e por quê)',
    '',
    '| Pedido | Situação |',
    '|---|---|',
    '| **Descontos concedidos** | Não há campo de desconto. O que existe é o preço praticado por item × o preço de tabela do produto — a coluna `diferenca_vs_tabela` em `01_vendas_itens.csv` é esse desconto implícito. Pedidos de bonificação vêm marcados (`bonificacao`). |',
    '| **Devoluções de cliente** | Não há fluxo de devolução. O que há em `01_notas_fiscais_saida.csv` é `nota_referenciada`, `retorno_faccao` e `motivo_cancelamento` — devolução de facção e cancelamento, não devolução de venda. |',
    '| **Produtos em processo (WIP)** | Não há conta de WIP. O equivalente é a OP não concluída (`04_ordens_producao.csv`, qtd_cortada > qtd_concluida) e o kit que está na facção (`05_faccao_kits.csv`, expedido sem retorno). |',
    '| **Inventários anteriores** | Não há inventário fechado por data. O estoque é por etiqueta (`03_estoque_unidades.csv`): a posição em qualquer data se reconstrói por `criado_em` / `saida_em`. |',
    '| **Perdas, sobras e ajustes** | Perda de corte = programado − cortado, na OP. Sobra de tecido = `03_retalhos.csv` (em kg). Ajuste de material = `03_movimento_materiais.csv` com `origem` de ajuste. Não existe um "livro de perdas" único. |',
    '| **Tempo de produção** | Não há apontamento de tempo por operação. O que mede tempo é `05_faccao_eventos.csv` (carimbo de cada evento do kit) e `dias_na_faccao` em `05_faccao_kits.csv`. |',
    '| **Centros de custo** | Não existe cadastro de centro de custo. O mais próximo é `categoria` em contas a pagar e `setor` no produto/OP. |',
    '| **Fretes de compra** | Não há campo de frete na nota de entrada. Frete aparece como título em `06_contas_pagar.csv` com categoria FRETE. |',
    '| **Fabricação própria × revenda × serviço** | Existe `tipo_produto` em `01_vendas_itens.csv` (campo `tipo` do produto), mas **não está preenchido de forma consistente** — precisa de uma passada de classificação no cadastro antes de servir para apuração. |',
    '| **Tabela `Estoque`** | Está vazia (1 linha órfã). O estoque de verdade é `UnidadeEstoque`, já exportado. Não use a tabela antiga. |',
    '',
    '## Avisos de qualidade do dado',
    '',
    '- **Custo de ficha**: `custo_unit_ficha` é o custo cadastrado no produto, não o custo apurado. O custo real por peça se monta com `04_ficha_tecnica_consumo.csv` (BOM) × preço de compra de `02_compras_itens.csv` + mão de obra de `05_faccao_kits.csv`.',
    '- **Conversão metro ↔ quilo**: tecido é comprado em KG e consumido em METRO. A conversão é `largura × gramatura ÷ 1000` (kg por metro), com os dados de `03_materiais_saldo.csv`. Onde a unidade do consumo difere da unidade de compra, a coluna `custo_na_peca` vem marcada para converter.',
    '- **Vendedor**: a carteira sai de `Cliente.representante` e de `Pedido.comissaoRepresentante` (texto, casado por nome). `Pedido.vendedorId` está quase sempre vazio nos dados antigos.',
    '- **Nada de credencial**: tokens, chaves PIX, dados bancários, anexos e imagens ficaram fora de propósito.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(SAIDA, 'INDICE.md'), idx, 'utf8');

  console.log(`\nÍNDICE.md gravado.`);
  console.log(`${resumo.length} arquivo(s) · ${totalLinhas.toLocaleString('pt-BR')} linha(s) no total.`);
  console.log(`Pasta: ${SAIDA}`);
})().catch((e) => { console.error('ERRO', e.message, '\n', e.stack?.split('\n').slice(0, 5).join('\n')); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
