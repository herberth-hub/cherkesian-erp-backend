/**
 * ORDENS DE EXPEDIÇÃO — o que foi ENVIADO ao setor de expedição e ainda não saiu.
 *
 * É a tela inicial do perfil `expedicao`: em vez de alguém avisar de boca "tem
 * pedido para despachar", a expedição gerada no pedido aparece aqui como uma
 * NOVA ORDEM, e o clique leva direto à conferência (bipar e despachar).
 *
 * O retrato sai SEM dinheiro de propósito: quem confere e despacha precisa saber
 * o que vai na caixa (peça, cor, tamanho, quantidade), não quanto custa. O
 * `valorUnit` do snapshot da expedição fica de fora.
 */

/** Em que ponto do trabalho da expedição a ordem está. */
export type SituacaoOrdem = 'nova' | 'em_conferencia' | 'aguardando_despacho';

export type ItemOrdem = {
  descricao: string;
  cor: string | null;
  quantidade: number;
  /** Tamanho → quantidade, quando o item tem grade. */
  grade: Record<string, number> | null;
};

export type OrdemExpedicao = {
  id: number;
  numero: string;
  situacao: SituacaoOrdem;
  pedidoId: number | null;
  pedidoNumero: string | null;
  clienteNome: string | null;
  cidadeUf: string | null;
  pecas: number;
  pecasConferidas: number;
  volumes: number;
  parcial: boolean;
  /** Saída sem pedido e sem NF (amostra, piloto, reposição…): o motivo. */
  motivoAvulsa: string | null;
  nf: string | null;
  transportadora: string | null;
  /** Quando a ordem chegou ao setor (criação da expedição). */
  enviadaEm: Date;
  /** Dias corridos desde que chegou — é o que mostra ordem esquecida. */
  diasNoSetor: number;
  /** Prazo de entrega combinado no pedido, quando há. */
  prazoEntrega: Date | null;
  /** Padrão de entrega/etiquetagem do pedido (mesmo JSON que a conferência mostra). */
  instrucoesEntrega: unknown;
  itens: ItemOrdem[];
  /** Peças que faltam no ESTOQUE para terminar a conferência (ver falta-estoque.ts). */
  faltaEstoque?: import('./falta-estoque').FaltaEstoque | null;
};

type LinhaExpedicao = {
  id: number;
  numero: string;
  pedidoId: number | null;
  clienteId: number;
  cidadeUf: string | null;
  pecas: number;
  pecasConferidas: number;
  volumes: number;
  parcial: boolean;
  motivoAvulsa: string | null;
  nf: string | null;
  transportadora: string | null;
  conferenciaStatus: string;
  itens: unknown;
  data: Date;
};

type PedidoDaOrdem = {
  id: number;
  numero: string;
  prazoEntrega: Date | null;
  instrucoesEntrega: unknown;
  itens: Array<{ descricao: string; cor: string | null; quantidade: number; grade: unknown }>;
};

const ORDEM_SITUACAO: Record<SituacaoOrdem, number> = { nova: 0, em_conferencia: 1, aguardando_despacho: 2 };

/**
 * `pendente` = ninguém bipou nada ainda → NOVA. `conferindo` = começou.
 * `conferida` = tudo conferido, falta só registrar a saída.
 * Qualquer valor desconhecido cai em "nova": é melhor a ordem aparecer como
 * trabalho a fazer do que sumir da tela de quem precisa despachar.
 */
export function situacaoDaOrdem(conferenciaStatus: string | null | undefined): SituacaoOrdem {
  if (conferenciaStatus === 'conferindo') return 'em_conferencia';
  if (conferenciaStatus === 'conferida') return 'aguardando_despacho';
  return 'nova';
}

function gradeLimpa(g: unknown): Record<string, number> | null {
  if (!g || typeof g !== 'object' || Array.isArray(g)) return null;
  const out: Record<string, number> = {};
  for (const [t, q] of Object.entries(g as Record<string, unknown>)) {
    const n = Number(q);
    if (n > 0) out[t] = n;
  }
  return Object.keys(out).length ? out : null;
}

/** Itens da ordem: o snapshot DESTA expedição; sem snapshot (expedição antiga), o pedido inteiro. */
function itensDaOrdem(snapshot: unknown, pedido: PedidoDaOrdem | undefined): ItemOrdem[] {
  const doSnapshot = Array.isArray(snapshot) ? (snapshot as Array<Record<string, unknown>>) : [];
  const fonte: Array<Record<string, unknown>> = doSnapshot.length
    ? doSnapshot
    : ((pedido?.itens ?? []) as unknown as Array<Record<string, unknown>>);
  return fonte.map((it) => {
    const grade = gradeLimpa(it.grade);
    const daGrade = grade ? Object.values(grade).reduce((s, q) => s + q, 0) : 0;
    return {
      descricao: String(it.descricao ?? ''),
      cor: it.cor ? String(it.cor) : null,
      // Com grade, a quantidade é a soma dela — é o que a conferência vai cobrar.
      quantidade: daGrade || Number(it.quantidade) || 0,
      grade,
    };
  });
}

/**
 * Monta as ordens abertas, na sequência em que a expedição deve olhar:
 * primeiro as NOVAS, depois as que já estão em conferência, por fim as conferidas
 * que só faltam sair. Dentro de cada grupo, a mais antiga primeiro (fila).
 */
export function montarOrdens(
  expedicoes: LinhaExpedicao[],
  nomeDoCliente: Map<number, string>,
  pedidos: Map<number, PedidoDaOrdem>,
  agora: Date = new Date(),
): OrdemExpedicao[] {
  const DIA = 24 * 60 * 60 * 1000;
  return expedicoes
    .filter((e) => e.conferenciaStatus !== 'despachado')
    .map((e) => {
      const ped = e.pedidoId ? pedidos.get(e.pedidoId) : undefined;
      return {
        id: e.id,
        numero: e.numero,
        situacao: situacaoDaOrdem(e.conferenciaStatus),
        pedidoId: e.pedidoId,
        pedidoNumero: ped?.numero ?? null,
        clienteNome: nomeDoCliente.get(e.clienteId) ?? null,
        cidadeUf: e.cidadeUf,
        pecas: e.pecas,
        pecasConferidas: e.pecasConferidas,
        volumes: e.volumes,
        parcial: e.parcial,
        motivoAvulsa: e.motivoAvulsa,
        nf: e.nf,
        transportadora: e.transportadora,
        enviadaEm: e.data,
        diasNoSetor: Math.max(0, Math.floor((agora.getTime() - new Date(e.data).getTime()) / DIA)),
        prazoEntrega: ped?.prazoEntrega ?? null,
        instrucoesEntrega: ped?.instrucoesEntrega ?? null,
        itens: itensDaOrdem(e.itens, ped),
      };
    })
    .sort(
      (a, b) =>
        ORDEM_SITUACAO[a.situacao] - ORDEM_SITUACAO[b.situacao] ||
        new Date(a.enviadaEm).getTime() - new Date(b.enviadaEm).getTime() ||
        a.id - b.id,
    );
}
