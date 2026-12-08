/**
 * PLANO DE CONTAS GERENCIAL PADRÃO — cópia fiel do plano do CFO Cherkesian
 * (cfo/src/gerencial/plano/contas.ts e de-para.ts), gerada por script em 2026-12-08.
 *
 * NÃO é plano contábil. Não serve para SPED, ECD nem ECF e não substitui o plano
 * oficial de nenhuma das empresas. Serve para LER o resultado.
 *
 * Por que copiar em vez de inventar: o CFO e o ERP precisam chamar a mesma
 * despesa pelo mesmo código, senão a DRE de um não bate com a do outro. Quem
 * mudar a árvore lá, regenera aqui — não edite à mão.
 *
 * As 29 regras de categoria entram no ERP como SUGESTÃO: só viram vínculo
 * confirmado quando alguém do financeiro aceita na tela.
 */
export type ClasseConta = 'ativo' | 'passivo' | 'receita' | 'deducao' | 'custo' | 'despesa' | 'resultado';
export type NaturezaConta = 'devedora' | 'credora';

export interface ContaPadrao {
  codigo: string;
  nome: string;
  classe: ClasseConta;
  natureza: NaturezaConta;
  /** Só soma as filhas; não recebe lançamento. */
  sintetica?: boolean;
  /** Conta "…99": destino do que não dá para classificar. */
  naoClassificado?: boolean;
  /** Linhas de resultado (grupo 9): como são calculadas. */
  formula?: string;
}

export interface SugestaoCategoria {
  conceito: string;
  /** Grafias que o ERP usa para o conceito. */
  grafias: string[];
  /** Conta sugerida. Quando há `dependeDe`, é a conta de ESPERA, não o destino final. */
  conta: string;
  /** O que falta decidir para o valor sair da conta de espera. */
  dependeDe?: string;
  /** Destinos possíveis depois da decisão (resposta -> conta). */
  destinos?: Record<string, string>;
}

export const PLANO_PADRAO: readonly ContaPadrao[] = [
  { codigo: "1", nome: "ATIVO", classe: "ativo", natureza: "devedora", sintetica: true },
  { codigo: "1.1", nome: "Caixa e equivalentes", classe: "ativo", natureza: "devedora", sintetica: true },
  { codigo: "1.1.01", nome: "Caixa", classe: "ativo", natureza: "devedora" },
  { codigo: "1.1.02", nome: "Conta corrente", classe: "ativo", natureza: "devedora" },
  { codigo: "1.1.03", nome: "Aplicação financeira", classe: "ativo", natureza: "devedora" },
  { codigo: "1.2", nome: "Contas a receber de clientes", classe: "ativo", natureza: "devedora", sintetica: true },
  { codigo: "1.2.01", nome: "Títulos a receber — a vencer", classe: "ativo", natureza: "devedora" },
  { codigo: "1.2.02", nome: "Títulos a receber — vencidos", classe: "ativo", natureza: "devedora" },
  { codigo: "1.2.99", nome: "Títulos a receber sem empresa atribuída", classe: "ativo", natureza: "devedora", naoClassificado: true },
  { codigo: "1.3", nome: "Estoques", classe: "ativo", natureza: "devedora", sintetica: true },
  { codigo: "1.3.01", nome: "Matéria-prima e materiais", classe: "ativo", natureza: "devedora" },
  { codigo: "1.3.02", nome: "Produto em processo", classe: "ativo", natureza: "devedora" },
  { codigo: "1.3.03", nome: "Produto acabado", classe: "ativo", natureza: "devedora" },
  { codigo: "1.4", nome: "Imobilizado", classe: "ativo", natureza: "devedora", sintetica: true },
  { codigo: "1.4.01", nome: "Máquinas e equipamentos de produção", classe: "ativo", natureza: "devedora" },
  { codigo: "1.4.02", nome: "Móveis e instalações", classe: "ativo", natureza: "devedora" },
  { codigo: "1.4.03", nome: "Veículos", classe: "ativo", natureza: "devedora" },
  { codigo: "1.4.04", nome: "Equipamentos de informática", classe: "ativo", natureza: "devedora" },
  { codigo: "1.4.09", nome: "(−) Depreciação acumulada", classe: "ativo", natureza: "credora" },
  { codigo: "1.5", nome: "Intercompany a receber", classe: "ativo", natureza: "devedora", sintetica: true },
  { codigo: "1.5.01", nome: "A receber de HC Quality", classe: "ativo", natureza: "devedora" },
  { codigo: "1.5.02", nome: "A receber de Cherkesian Têxtil", classe: "ativo", natureza: "devedora" },
  { codigo: "1.5.03", nome: "A receber de Yerevan Confecções", classe: "ativo", natureza: "devedora" },
  { codigo: "1.9", nome: "Ativo não classificado", classe: "ativo", natureza: "devedora", sintetica: true },
  { codigo: "1.9.99", nome: "Ativo sem conta definida", classe: "ativo", natureza: "devedora", naoClassificado: true },
  { codigo: "2", nome: "PASSIVO", classe: "passivo", natureza: "credora", sintetica: true },
  { codigo: "2.1", nome: "Fornecedores", classe: "passivo", natureza: "credora", sintetica: true },
  { codigo: "2.1.01", nome: "Fornecedores de material", classe: "passivo", natureza: "credora" },
  { codigo: "2.1.02", nome: "Fornecedores de serviço / facção", classe: "passivo", natureza: "credora" },
  { codigo: "2.1.99", nome: "A pagar sem empresa atribuída", classe: "passivo", natureza: "credora", naoClassificado: true },
  { codigo: "2.2", nome: "Obrigações trabalhistas", classe: "passivo", natureza: "credora", sintetica: true },
  { codigo: "2.2.01", nome: "Salários a pagar", classe: "passivo", natureza: "credora" },
  { codigo: "2.2.02", nome: "Encargos a pagar (FGTS, INSS)", classe: "passivo", natureza: "credora" },
  { codigo: "2.2.03", nome: "Férias e 13º provisionados", classe: "passivo", natureza: "credora" },
  { codigo: "2.3", nome: "Obrigações tributárias", classe: "passivo", natureza: "credora", sintetica: true },
  { codigo: "2.3.01", nome: "Impostos sobre venda a recolher", classe: "passivo", natureza: "credora" },
  { codigo: "2.3.02", nome: "Tributos parcelados", classe: "passivo", natureza: "credora" },
  { codigo: "2.4", nome: "Empréstimos e financiamentos", classe: "passivo", natureza: "credora", sintetica: true },
  { codigo: "2.4.01", nome: "Pronampe", classe: "passivo", natureza: "credora" },
  { codigo: "2.4.02", nome: "Consórcio", classe: "passivo", natureza: "credora" },
  { codigo: "2.4.03", nome: "Antecipação de recebível / factoring", classe: "passivo", natureza: "credora" },
  { codigo: "2.4.04", nome: "Outros financiamentos", classe: "passivo", natureza: "credora" },
  { codigo: "2.5", nome: "Acordos e dívidas renegociadas", classe: "passivo", natureza: "credora", sintetica: true },
  { codigo: "2.5.01", nome: "Acordos com fornecedores", classe: "passivo", natureza: "credora" },
  { codigo: "2.6", nome: "Intercompany a pagar", classe: "passivo", natureza: "credora", sintetica: true },
  { codigo: "2.6.01", nome: "A pagar à HC Quality", classe: "passivo", natureza: "credora" },
  { codigo: "2.6.02", nome: "A pagar à Cherkesian Têxtil", classe: "passivo", natureza: "credora" },
  { codigo: "2.6.03", nome: "A pagar à Yerevan Confecções", classe: "passivo", natureza: "credora" },
  { codigo: "2.9", nome: "Passivo não classificado", classe: "passivo", natureza: "credora", sintetica: true },
  { codigo: "2.9.99", nome: "Passivo sem conta definida", classe: "passivo", natureza: "credora", naoClassificado: true },
  { codigo: "3", nome: "RECEITA OPERACIONAL", classe: "receita", natureza: "credora", sintetica: true },
  { codigo: "3.1", nome: "Receita de venda de produtos", classe: "receita", natureza: "credora", sintetica: true },
  { codigo: "3.1.01", nome: "Venda de confecção — mercado interno", classe: "receita", natureza: "credora" },
  { codigo: "3.1.02", nome: "Venda com entrega futura (faturamento)", classe: "receita", natureza: "credora" },
  { codigo: "3.1.03", nome: "Venda de revenda", classe: "receita", natureza: "credora" },
  { codigo: "3.1.04", nome: "Serviço de industrialização para terceiros", classe: "receita", natureza: "credora" },
  { codigo: "3.2", nome: "Outras receitas operacionais", classe: "receita", natureza: "credora", sintetica: true },
  { codigo: "3.2.01", nome: "Frete cobrado do cliente", classe: "receita", natureza: "credora" },
  { codigo: "3.2.02", nome: "Juros e multa de atraso recebidos", classe: "receita", natureza: "credora" },
  { codigo: "3.2.99", nome: "Outras receitas não classificadas", classe: "receita", natureza: "credora", naoClassificado: true },
  { codigo: "3.9", nome: "(−) Devoluções e cancelamentos", classe: "receita", natureza: "devedora", sintetica: true },
  { codigo: "3.9.01", nome: "Devolução de venda", classe: "receita", natureza: "devedora" },
  { codigo: "3.9.02", nome: "Cancelamento de nota fiscal", classe: "receita", natureza: "devedora" },
  { codigo: "4", nome: "DEDUÇÕES DA RECEITA", classe: "deducao", natureza: "devedora", sintetica: true },
  { codigo: "4.1", nome: "Impostos sobre vendas — Lucro Real / Presumido", classe: "deducao", natureza: "devedora", sintetica: true },
  { codigo: "4.1.01", nome: "ICMS", classe: "deducao", natureza: "devedora" },
  { codigo: "4.1.02", nome: "PIS", classe: "deducao", natureza: "devedora" },
  { codigo: "4.1.03", nome: "COFINS", classe: "deducao", natureza: "devedora" },
  { codigo: "4.1.04", nome: "IPI", classe: "deducao", natureza: "devedora" },
  { codigo: "4.1.05", nome: "ISS", classe: "deducao", natureza: "devedora" },
  { codigo: "4.2", nome: "Simples Nacional", classe: "deducao", natureza: "devedora", sintetica: true },
  { codigo: "4.2.01", nome: "DAS — guia unificada", classe: "deducao", natureza: "devedora" },
  { codigo: "4.9", nome: "Deduções não apuráveis", classe: "deducao", natureza: "devedora", sintetica: true },
  { codigo: "4.9.99", nome: "Notas sem totais fiscais no XML", classe: "deducao", natureza: "devedora", naoClassificado: true },
  { codigo: "5", nome: "CUSTOS INDUSTRIAIS (CPV)", classe: "custo", natureza: "devedora", sintetica: true },
  { codigo: "5.1", nome: "Matéria-prima e materiais", classe: "custo", natureza: "devedora", sintetica: true },
  { codigo: "5.1.01", nome: "Malha e tecido", classe: "custo", natureza: "devedora" },
  { codigo: "5.1.02", nome: "Aviamentos", classe: "custo", natureza: "devedora" },
  { codigo: "5.1.03", nome: "Embalagem", classe: "custo", natureza: "devedora" },
  { codigo: "5.1.04", nome: "Etiquetas e composição", classe: "custo", natureza: "devedora" },
  { codigo: "5.1.05", nome: "Insumos de produção", classe: "custo", natureza: "devedora" },
  { codigo: "5.1.06", nome: "Mercadoria para revenda", classe: "custo", natureza: "devedora" },
  { codigo: "5.1.09", nome: "(±) Variação de estoque de materiais", classe: "custo", natureza: "devedora" },
  { codigo: "5.2", nome: "Mão de obra direta", classe: "custo", natureza: "devedora", sintetica: true },
  { codigo: "5.2.01", nome: "Salários de produção", classe: "custo", natureza: "devedora" },
  { codigo: "5.2.02", nome: "Encargos sobre folha de produção", classe: "custo", natureza: "devedora" },
  { codigo: "5.2.03", nome: "Benefícios de produção", classe: "custo", natureza: "devedora" },
  { codigo: "5.2.04", nome: "Horas extras de produção", classe: "custo", natureza: "devedora" },
  { codigo: "5.3", nome: "Facção e serviços terceirizados", classe: "custo", natureza: "devedora", sintetica: true },
  { codigo: "5.3.01", nome: "Facção — costura", classe: "custo", natureza: "devedora" },
  { codigo: "5.3.02", nome: "Facção — corte", classe: "custo", natureza: "devedora" },
  { codigo: "5.3.03", nome: "Bordado, estampa e lavanderia", classe: "custo", natureza: "devedora" },
  { codigo: "5.3.04", nome: "Outros serviços de industrialização", classe: "custo", natureza: "devedora" },
  { codigo: "5.4", nome: "Custos indiretos de fabricação", classe: "custo", natureza: "devedora", sintetica: true },
  { codigo: "5.4.01", nome: "Aluguel do parque produtivo", classe: "custo", natureza: "devedora" },
  { codigo: "5.4.02", nome: "Energia e utilidades da produção", classe: "custo", natureza: "devedora" },
  { codigo: "5.4.03", nome: "Manutenção de máquinas", classe: "custo", natureza: "devedora" },
  { codigo: "5.4.04", nome: "Depreciação de máquinas", classe: "custo", natureza: "devedora" },
  { codigo: "5.4.05", nome: "Supervisão e PCP", classe: "custo", natureza: "devedora" },
  { codigo: "5.4.06", nome: "Frete de insumo e remessa de facção", classe: "custo", natureza: "devedora" },
  { codigo: "5.9", nome: "Custo não classificado", classe: "custo", natureza: "devedora", sintetica: true },
  { codigo: "5.9.99", nome: "Custo industrial sem conta definida", classe: "custo", natureza: "devedora", naoClassificado: true },
  { codigo: "6", nome: "DESPESAS OPERACIONAIS", classe: "despesa", natureza: "devedora", sintetica: true },
  { codigo: "6.1", nome: "Despesas comerciais", classe: "despesa", natureza: "devedora", sintetica: true },
  { codigo: "6.1.01", nome: "Comissão de representante", classe: "despesa", natureza: "devedora" },
  { codigo: "6.1.02", nome: "Comissão interna e prêmio", classe: "despesa", natureza: "devedora" },
  { codigo: "6.1.03", nome: "Frete de entrega ao cliente", classe: "despesa", natureza: "devedora" },
  { codigo: "6.1.04", nome: "Marketing, feiras e material promocional", classe: "despesa", natureza: "devedora" },
  { codigo: "6.1.05", nome: "Amostras e peças piloto", classe: "despesa", natureza: "devedora" },
  { codigo: "6.1.06", nome: "Marketplace, portal e e-commerce", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2", nome: "Despesas administrativas", classe: "despesa", natureza: "devedora", sintetica: true },
  { codigo: "6.2.01", nome: "Salários administrativos", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.02", nome: "Encargos administrativos", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.03", nome: "Benefícios administrativos", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.04", nome: "Pró-labore", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.05", nome: "Aluguel administrativo e condomínio", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.06", nome: "Contabilidade e consultoria", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.07", nome: "Tecnologia, software e telecom", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.08", nome: "Material de escritório, uso e consumo", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.09", nome: "Seguros", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.10", nome: "Viagens e deslocamento", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.11", nome: "Tributos não incidentes sobre venda", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.12", nome: "Despesas gerais", classe: "despesa", natureza: "devedora" },
  { codigo: "6.2.99", nome: "Despesa administrativa não classificada", classe: "despesa", natureza: "devedora", naoClassificado: true },
  { codigo: "6.3", nome: "Despesas compartilhadas do grupo", classe: "despesa", natureza: "devedora", sintetica: true },
  { codigo: "6.3.01", nome: "Rateio de administração do grupo", classe: "despesa", natureza: "devedora" },
  { codigo: "6.3.02", nome: "Rateio de plano de saúde do grupo", classe: "despesa", natureza: "devedora" },
  { codigo: "6.3.99", nome: "Compartilhada ainda não rateada", classe: "despesa", natureza: "devedora", naoClassificado: true },
  { codigo: "7", nome: "RESULTADO FINANCEIRO", classe: "resultado", natureza: "devedora", sintetica: true },
  { codigo: "7.1", nome: "Receitas financeiras", classe: "resultado", natureza: "credora", sintetica: true },
  { codigo: "7.1.01", nome: "Rendimento de aplicação", classe: "resultado", natureza: "credora" },
  { codigo: "7.1.02", nome: "Juros recebidos de cliente", classe: "resultado", natureza: "credora" },
  { codigo: "7.1.03", nome: "Descontos obtidos", classe: "resultado", natureza: "credora" },
  { codigo: "7.2", nome: "Despesas financeiras", classe: "resultado", natureza: "devedora", sintetica: true },
  { codigo: "7.2.01", nome: "Juros de empréstimo", classe: "resultado", natureza: "devedora" },
  { codigo: "7.2.02", nome: "Juros e multa pagos por atraso", classe: "resultado", natureza: "devedora" },
  { codigo: "7.2.03", nome: "Tarifas bancárias", classe: "resultado", natureza: "devedora" },
  { codigo: "7.2.04", nome: "Antecipação de recebível / factoring", classe: "resultado", natureza: "devedora" },
  { codigo: "7.2.05", nome: "IOF", classe: "resultado", natureza: "devedora" },
  { codigo: "7.2.06", nome: "Encargos de consórcio", classe: "resultado", natureza: "devedora" },
  { codigo: "7.2.07", nome: "Variação cambial", classe: "resultado", natureza: "devedora" },
  { codigo: "8", nome: "OUTRAS RECEITAS E DESPESAS (não operacional)", classe: "resultado", natureza: "devedora", sintetica: true },
  { codigo: "8.1", nome: "Ganho/perda na venda de imobilizado", classe: "resultado", natureza: "devedora" },
  { codigo: "8.2", nome: "Acordos e dívidas renegociadas", classe: "resultado", natureza: "devedora" },
  { codigo: "8.3", nome: "Multas e autos de infração", classe: "resultado", natureza: "devedora" },
  { codigo: "9", nome: "RESULTADO", classe: "resultado", natureza: "devedora", sintetica: true },
  { codigo: "9.1", nome: "Receita líquida", classe: "resultado", natureza: "credora", sintetica: true, formula: "3 − 3.9 − 4" },
  { codigo: "9.2", nome: "Margem bruta", classe: "resultado", natureza: "credora", sintetica: true, formula: "9.1 − 5" },
  { codigo: "9.3", nome: "Resultado operacional", classe: "resultado", natureza: "credora", sintetica: true, formula: "9.2 − 6" },
  { codigo: "9.4", nome: "Resultado antes de IR/CSLL", classe: "resultado", natureza: "credora", sintetica: true, formula: "9.3 + 7 + 8" },
  { codigo: "9.5", nome: "IRPJ e CSLL", classe: "resultado", natureza: "devedora", sintetica: true, formula: "— (depende do contador)" },
  { codigo: "9.6", nome: "Resultado líquido gerencial", classe: "resultado", natureza: "credora", sintetica: true, formula: "9.4 − 9.5" },
];

export const SUGESTOES_CATEGORIA: readonly SugestaoCategoria[] = [
  { conceito: "Folha de pagamento", grafias: ["FOLHA DE PAGAMENTO","Salário"], conta: "6.3.99", dependeDe: "critério de rateio aprovado (§5.1 do D7: cadastrar os 6 funcionários no CFO com empresa e centro de custo, ou um percentual fixo decidido e documentado)", destinos: {"producao":"5.2.01","administrativo":"6.2.01"} },
  { conceito: "Matéria-prima", grafias: ["Matéria-prima","MATÉRIA PRIMA"], conta: "5.1.01" },
  { conceito: "Facção — costura", grafias: ["FACÇÃO","Facção / Mão de obra","Facção"], conta: "5.3.01" },
  { conceito: "Consórcio", grafias: ["Consórcio"], conta: "2.4.02" },
  { conceito: "Pronampe", grafias: ["PRONAMPE - EMPRESTIMO"], conta: "2.4.01" },
  { conceito: "Impostos (a pagar)", grafias: ["IMPOSTOS"], conta: "6.2.99", dependeDe: "o tributo discriminado no título e o regime da empresa dona dele", destinos: {"das_simples":"4.2.01","nao_incidente_sobre_venda":"6.2.11"} },
  { conceito: "Aluguel", grafias: ["Aluguel"], conta: "6.2.99", dependeDe: "critério de rateio do imóvel entre parque produtivo e administração", destinos: {"producao":"5.4.01","administrativo":"6.2.05"} },
  { conceito: "Consultoria", grafias: ["CONSULTORIA"], conta: "6.2.06" },
  { conceito: "Plano de saúde", grafias: ["Plano de Saúde"], conta: "6.3.02", dependeDe: "o mesmo critério de rateio da folha, mais a empresa de cada título", destinos: {"producao":"5.2.03","administrativo":"6.2.03"} },
  { conceito: "Contabilidade", grafias: ["Contabilidade"], conta: "6.2.06" },
  { conceito: "Acordo VDM", grafias: ["ACORDO VDM"], conta: "8.2" },
  { conceito: "Factoring", grafias: ["FACTORING"], conta: "7.2.04" },
  { conceito: "Aviamentos", grafias: ["Aviamento","Aviamentos"], conta: "5.1.02" },
  { conceito: "Acordos e dívidas", grafias: ["ACORDOS/DIVIDAS"], conta: "8.2" },
  { conceito: "Tecnologia e sistemas", grafias: ["TECNOLOGIA","INFORMÁTICA","SISTEMA","REDE PABX"], conta: "6.2.07" },
  { conceito: "Condomínio", grafias: ["Condomínio"], conta: "6.2.05" },
  { conceito: "Frete", grafias: ["FRETE"], conta: "6.2.99", dependeDe: "vínculo do título com NotaEntrada (entrada = custo) ou com Pedido/entrega (saída = despesa)", destinos: {"entrada":"5.4.06","saida":"6.1.03"} },
  { conceito: "Telefone e internet", grafias: ["TELEFONE/INTERNET"], conta: "6.2.07" },
  { conceito: "Uso e consumo", grafias: ["Uso e Consumo"], conta: "6.2.08" },
  { conceito: "Prestação de serviço (genérica)", grafias: ["PRESTAÇÃO DE SERVIÇO"], conta: "6.2.99" },
  { conceito: "Seguros", grafias: ["SEGURO"], conta: "6.2.09" },
  { conceito: "Imobilizado", grafias: ["Imobilizado"], conta: "1.9.99", dependeDe: "qual bem foi comprado (o título diz só \"Imobilizado\")", destinos: {"maquina_producao":"1.4.01","moveis":"1.4.02","veiculo":"1.4.03","informatica":"1.4.04"} },
  { conceito: "Reembolso", grafias: ["REEMBOLSO"], conta: "6.2.99" },
  { conceito: "Insumos de produção", grafias: ["INSUMOS"], conta: "5.1.05" },
  { conceito: "DARE-SP", grafias: ["DARE-SP"], conta: "6.2.11" },
  { conceito: "Fornecedor (genérico)", grafias: ["FORNECEDOR"], conta: "6.2.99" },
  { conceito: "Mercadoria para revenda", grafias: ["Revenda"], conta: "5.1.06" },
  { conceito: "IPTU", grafias: ["IPTU"], conta: "6.2.11" },
  { conceito: "Motoboy", grafias: ["MOTOBOY"], conta: "6.1.03" },
];
