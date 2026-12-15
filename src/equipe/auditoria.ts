/**
 * AUDITORIA DO PEDIDO — as regras que a auditora (Helena) aplica.
 *
 * Primeiro passo do Quality Intelligence (docs/quality-intelligence), aprovado
 * pelo Herberth em 15/12/2026 como "robô auditor só de leitura":
 *
 * - QUEM DECIDE É A REGRA, não a IA. Estas funções são puras e testadas; a IA só
 *   explica os achados e sugere o que fazer.
 * - Só APONTA. Não bloqueia etapa, não altera o ERP, não aprova nada (os gates
 *   G1–G8 estão em modo "alerta").
 * - Ausência de achado NÃO é conformidade: significa só que estas checagens
 *   automáticas não acharam nada. Conformidade exige evidência e auditoria.
 */

export type Severidade = 'critico' | 'alerta' | 'info';

export interface Achado {
  pedido: string;
  severidade: Severidade;
  /** Gate do fluxo (MAPA_PROCESSOS / ERP_INTEGRATION). */
  gate: 'G1' | 'G2' | 'G6' | 'G7' | 'G8' | 'PRAZO';
  etapa: 'Comercial' | 'Piloto' | 'Produção' | 'Expedição' | 'Fiscal' | 'Cliente';
  regra: string;
  texto: string;
}

export interface OpAuditada {
  numero: string;
  status: string;
  piloto: boolean;
  pilotoLiberado: boolean;
  entregaPrev: Date | null;
  quantidadeConcluida: number;
  baixaSemEtiqueta: boolean;
  baixaMotivo: string | null;
  etiquetas: Array<{ devidas: number; impressas: number }>;
}

export interface ExpedicaoAuditada {
  id: number;
  numero: string;
  conferenciaStatus: string;
  pecas: number;
  pecasConferidas: number;
  conferidoPor: string | null;
  dataSaida: Date | null;
  nf: string | null;
  motivoAvulsa: string | null;
  canhotoImg: boolean;
  rastreio: boolean;
  transportadora: string | null;
}

export interface NotaAuditada {
  numero: string;
  expedicaoId: number | null;
  status: string;
  tipo: string;
  emitidaEm: Date;
  motivo: string | null;
}

export interface AnomaliaAuditada {
  numero: string;
  titulo: string;
  gravidade: string;
  status: string;
  prazo: Date | null;
}

export interface PedidoAuditado {
  numero: string;
  etapa: string;
  clienteNome: string;
  prazoEntrega: Date | null;
  ordemCompraCliente: string | null;
  temArquivoOc: boolean;
  ops: OpAuditada[];
  expedicoes: ExpedicaoAuditada[];
  notas: NotaAuditada[];
  anomalias: AnomaliaAuditada[];
}

/** Etapas em que o pedido já foi aceito pelo cliente e está em andamento. */
const ETAPAS_ATIVAS = new Set(['aprovado', 'piloto', 'material', 'compra', 'producao', 'estoque', 'expedicao', 'parcial']);
const ANOMALIA_FECHADA = new Set(['resolvida', 'cancelada']);
const OP_JA_PRODUZINDO = new Set(['em_corte', 'em_producao', 'em_faccao', 'concluido']);
/** Dias depois da saída sem canhoto nem rastreio para virar achado. */
export const DIAS_SEM_COMPROVANTE = 10;

const DIA = 86_400_000;
const dias = (de: Date, ate: Date) => Math.floor((ate.getTime() - de.getTime()) / DIA);
const br = (d: Date) => d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

export function auditarPedido(p: PedidoAuditado, hoje = new Date()): Achado[] {
  const out: Achado[] = [];
  const add = (a: Omit<Achado, 'pedido'>) => out.push({ pedido: p.numero, ...a });
  if (p.etapa === 'orcamento' || p.etapa === 'cancelado') return out;
  const ativo = ETAPAS_ATIVAS.has(p.etapa);

  // ---- G1 · Comercial: o que foi combinado com o cliente está registrado?
  if (ativo && !p.prazoEntrega) {
    add({ severidade: 'alerta', gate: 'G1', etapa: 'Comercial', regra: 'G1-SEM-PRAZO', texto: 'Pedido em andamento sem prazo de entrega cadastrado.' });
  }
  if (ativo && !p.ordemCompraCliente && !p.temArquivoOc) {
    add({ severidade: 'info', gate: 'G1', etapa: 'Comercial', regra: 'G1-SEM-OC', texto: 'Sem ordem de compra do cliente (número ou arquivo) anexada ao pedido.' });
  }
  if (ativo && p.prazoEntrega && p.prazoEntrega < hoje) {
    const atraso = dias(p.prazoEntrega, hoje);
    if (atraso >= 1) {
      add({
        severidade: atraso > 15 ? 'critico' : 'alerta', gate: 'PRAZO', etapa: 'Comercial', regra: 'PRAZO-VENCIDO',
        texto: `Prazo de entrega ${br(p.prazoEntrega)} vencido há ${atraso} dia(s); pedido ainda na etapa "${p.etapa}".`,
      });
    }
  }

  // ---- G2 · Piloto e G6 · Produção
  for (const op of p.ops) {
    if (op.status === 'cancelado') continue;
    if (op.piloto && !op.pilotoLiberado && OP_JA_PRODUZINDO.has(op.status)) {
      add({ severidade: 'critico', gate: 'G2', etapa: 'Piloto', regra: 'G2-PRODUZIU-SEM-PILOTO', texto: `${op.numero} está em "${op.status}" sem a peça-piloto liberada.` });
    }
    if (op.baixaSemEtiqueta) {
      add({ severidade: 'alerta', gate: 'G6', etapa: 'Produção', regra: 'G6-BAIXA-SEM-ETIQUETA', texto: `${op.numero} teve baixa sem etiqueta de composição${op.baixaMotivo ? ` (motivo registrado: ${op.baixaMotivo})` : ' e sem motivo registrado'}.` });
    }
    if (op.status === 'concluido' && op.etiquetas.length) {
      const devidas = op.etiquetas.reduce((s, e) => s + e.devidas, 0);
      const impressas = op.etiquetas.reduce((s, e) => s + e.impressas, 0);
      if (impressas < devidas) {
        add({ severidade: 'alerta', gate: 'G6', etapa: 'Produção', regra: 'G6-ETIQUETA-FALTANDO', texto: `${op.numero} concluída com ${impressas} de ${devidas} etiquetas de composição impressas.` });
      }
    }
    if (op.status !== 'concluido' && op.entregaPrev && op.entregaPrev < hoje && dias(op.entregaPrev, hoje) >= 1) {
      add({ severidade: 'alerta', gate: 'PRAZO', etapa: 'Produção', regra: 'OP-ATRASADA', texto: `${op.numero} com previsão ${br(op.entregaPrev)} vencida há ${dias(op.entregaPrev, hoje)} dia(s), em "${op.status}".` });
    }
  }

  // ---- G7 · Expedição e nota
  const autorizadasPorExp = new Set(p.notas.filter((n) => n.status === 'autorizada' && n.expedicaoId != null).map((n) => n.expedicaoId));
  for (const e of p.expedicoes) {
    if (e.conferenciaStatus !== 'despachado') continue;
    if (!e.conferidoPor) {
      add({ severidade: 'alerta', gate: 'G7', etapa: 'Expedição', regra: 'G7-SEM-CONFERENCIA', texto: `${e.numero} saiu sem registro de quem conferiu (baixa direta, sem bipar as peças).` });
    } else if (e.pecasConferidas < e.pecas) {
      add({ severidade: 'critico', gate: 'G7', etapa: 'Expedição', regra: 'G7-CONFERENCIA-INCOMPLETA', texto: `${e.numero} saiu com ${e.pecasConferidas} de ${e.pecas} peças conferidas.` });
    }
    if (!e.nf && !autorizadasPorExp.has(e.id) && !e.motivoAvulsa) {
      add({ severidade: 'alerta', gate: 'G7', etapa: 'Fiscal', regra: 'G7-SAIU-SEM-NF', texto: `${e.numero} foi despachada sem nota fiscal registrada.` });
    }
    if (e.dataSaida && dias(e.dataSaida, hoje) > DIAS_SEM_COMPROVANTE && !e.canhotoImg && !e.rastreio) {
      add({ severidade: 'alerta', gate: 'G7', etapa: 'Expedição', regra: 'G7-SEM-COMPROVANTE', texto: `${e.numero} saiu em ${br(e.dataSaida)} (${e.transportadora ?? 'sem transportadora'}) e não tem canhoto nem rastreio registrado.` });
    }
  }

  // ---- Fiscal: nota rejeitada ou parada sem substituta autorizada
  const autorizadas = new Set(p.notas.filter((n) => n.status === 'autorizada').map((n) => n.expedicaoId ?? -1));
  for (const n of p.notas) {
    if (n.tipo !== 'venda' && n.tipo !== 'faturamento') continue;
    if (autorizadas.has(n.expedicaoId ?? -1)) continue;
    if (n.status === 'rejeitada') {
      add({ severidade: 'alerta', gate: 'G7', etapa: 'Fiscal', regra: 'NF-REJEITADA', texto: `NF ${n.numero} rejeitada${n.motivo ? `: ${n.motivo.slice(0, 160)}` : ''} — sem nota autorizada no lugar.` });
    } else if (n.status === 'pendente' && dias(n.emitidaEm, hoje) >= 1) {
      add({ severidade: 'alerta', gate: 'G7', etapa: 'Fiscal', regra: 'NF-PENDENTE', texto: `NF ${n.numero} pendente na SEFAZ há ${dias(n.emitidaEm, hoje)} dia(s).` });
    }
  }

  // ---- G8 · Cliente: reclamações/anomalias abertas
  for (const a of p.anomalias) {
    if (ANOMALIA_FECHADA.has(a.status)) continue;
    const vencida = a.prazo && a.prazo < hoje;
    add({
      severidade: a.gravidade === 'alta' || vencida ? 'critico' : 'alerta', gate: 'G8', etapa: 'Cliente', regra: 'G8-ANOMALIA-ABERTA',
      texto: `Anomalia ${a.numero} (${a.gravidade}) em "${a.status}": ${a.titulo.slice(0, 120)}${vencida ? ` — prazo ${br(a.prazo as Date)} vencido` : ''}.`,
    });
  }
  return out;
}

const PESO: Record<Severidade, number> = { critico: 0, alerta: 1, info: 2 };

export function ordenar(achados: Achado[]): Achado[] {
  return [...achados].sort((a, b) => PESO[a.severidade] - PESO[b.severidade] || a.pedido.localeCompare(b.pedido));
}

export function contar(achados: Achado[]) {
  return {
    critico: achados.filter((a) => a.severidade === 'critico').length,
    alerta: achados.filter((a) => a.severidade === 'alerta').length,
    info: achados.filter((a) => a.severidade === 'info').length,
  };
}

/** Limites do que a auditoria automática consegue ver hoje — vão junto de todo relatório. */
export const LIMITES_DA_AUDITORIA = [
  'O ERP não grava quem aprovou o pedido nem a peça-piloto: a aprovação não é auditável pelo sistema (ajuste E-1/E-2 do plano).',
  'Não há inspeção de recebimento, de processo nem final registrada no ERP: a qualidade da peça não é conferida por estas regras.',
  'Sem achado não quer dizer conforme: estas checagens só olham o que o ERP registra.',
];
