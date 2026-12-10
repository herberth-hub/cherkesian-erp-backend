/**
 * ENTREGAS DO MOTORISTA — o que saiu com o motorista da casa e ainda precisa do
 * canhoto assinado.
 *
 * O motorista não confere nem despacha: ele entrega. A tela dele (perfil
 * `motorista`) mostra só as expedições DESPACHADAS pelo canal "MOTORISTA DA
 * EMPRESA", e a única ação é fotografar o canhoto pelo celular. O canhoto é a
 * prova de entrega — é por ele que o pós-venda sabe que o cliente recebeu.
 *
 * Sem valores e sem itens: quem entrega precisa de cliente, endereço, nota e
 * quantos volumes está levando. Função pura (sem banco, sem relógio).
 */

/** Canal de envio que identifica a entrega feita pelo motorista da casa. */
export const CANAL_MOTORISTA = 'MOTORISTA DA EMPRESA';

/**
 * Prazo para o motorista TROCAR a foto que ele mesmo mandou (saiu tremida,
 * cortou a assinatura). Depois disso o canhoto é documento arquivado: quem
 * substitui é a expedição, pela tela dela.
 */
export const HORAS_PARA_TROCAR_FOTO = 24;

/** Quantas entregas já concluídas continuam na tela, para ele conferir que subiu. */
export const ENTREGUES_NA_TELA = 10;

export const ehEntregaDoMotorista = (transportadora: unknown): boolean =>
  String(transportadora ?? '').trim().toUpperCase() === CANAL_MOTORISTA;

export const podeTrocarFoto = (canhotoEm: Date | string | null | undefined, agora: Date): boolean => {
  if (!canhotoEm) return true;
  return agora.getTime() - new Date(canhotoEm).getTime() <= HORAS_PARA_TROCAR_FOTO * 3_600_000;
};

export interface EntregaMotorista {
  id: number;
  numero: string;
  pedidoNumero: string | null;
  clienteNome: string;
  /** Quem recebe, quando o pedido manda entregar em outro nome/endereço. */
  recebedor: string | null;
  endereco: string | null;
  cidadeUf: string | null;
  cep: string | null;
  /** Instrução de entrega escrita no pedido ("entregar na portaria 2"). */
  instrucoes: string | null;
  nf: string | null;
  volumes: number;
  pecas: number;
  saiuEm: Date | null;
  diasNaRua: number;
  entregue: boolean;
  canhotoEm: Date | null;
  podeTrocarFoto: boolean;
}

interface ExpDespachada {
  id: number;
  numero: string;
  pedidoId: number | null;
  clienteId: number;
  endereco: string | null;
  cidadeUf: string | null;
  cep: string | null;
  nf: string | null;
  volumes: number | null;
  pecas: number | null;
  transportadora: string | null;
  conferenciaStatus: string | null;
  dataSaida: Date | null;
  canhotoEm: Date | null;
}

interface PedidoDaEntrega {
  id: number;
  numero: string;
  instrucoesEntrega: unknown;
}

const limpo = (v: unknown): string | null => {
  const s = String(v ?? '').trim();
  return s || null;
};

export function montarEntregas(
  expedicoes: ExpDespachada[],
  nomeDoCliente: Map<number, string>,
  pedidos: Map<number, PedidoDaEntrega>,
  agora: Date = new Date(),
): EntregaMotorista[] {
  const linhas = expedicoes
    .filter((e) => e.conferenciaStatus === 'despachado' && ehEntregaDoMotorista(e.transportadora))
    .map((e): EntregaMotorista => {
      const ped = e.pedidoId ? pedidos.get(e.pedidoId) : undefined;
      const inst = (ped?.instrucoesEntrega ?? null) as { entrega?: Record<string, unknown>; instrucoes?: unknown } | null;
      const ent = inst?.entrega ?? null;
      // Endereço: o do pedido (instrução de entrega) vale mais que o do cadastro,
      // que é o que a expedição copiou quando nasceu.
      const temEnt = !!ent && !!(limpo(ent.logradouro) || limpo(ent.cidade) || limpo(ent.cep));
      const cidadeEnt = temEnt ? [limpo(ent!.cidade), limpo(ent!.uf)].filter(Boolean).join('/') : '';
      return {
        id: e.id,
        numero: e.numero,
        pedidoNumero: ped?.numero ?? null,
        clienteNome: nomeDoCliente.get(e.clienteId) ?? '—',
        recebedor: temEnt ? limpo(ent!.razaoSocial) : null,
        endereco: temEnt ? [limpo(ent!.logradouro), limpo(ent!.bairro)].filter(Boolean).join(' — ') || null : limpo(e.endereco),
        cidadeUf: temEnt ? cidadeEnt || null : limpo(e.cidadeUf),
        cep: temEnt ? limpo(ent!.cep) : limpo(e.cep),
        instrucoes: limpo(inst?.instrucoes),
        nf: limpo(e.nf),
        volumes: e.volumes ?? 1,
        pecas: e.pecas ?? 0,
        saiuEm: e.dataSaida,
        diasNaRua: e.dataSaida ? Math.max(0, Math.floor((agora.getTime() - new Date(e.dataSaida).getTime()) / 86_400_000)) : 0,
        entregue: !!e.canhotoEm,
        canhotoEm: e.canhotoEm,
        podeTrocarFoto: podeTrocarFoto(e.canhotoEm, agora),
      };
    });
  const tempo = (d: Date | null) => (d ? new Date(d).getTime() : 0);
  // Sem canhoto primeiro, a saída mais recente no topo (é a que está no caminhão).
  const pendentes = linhas.filter((l) => !l.entregue).sort((a, b) => tempo(b.saiuEm) - tempo(a.saiuEm) || b.id - a.id);
  const entregues = linhas.filter((l) => l.entregue).sort((a, b) => tempo(b.canhotoEm) - tempo(a.canhotoEm)).slice(0, ENTREGUES_NA_TELA);
  return [...pendentes, ...entregues];
}
