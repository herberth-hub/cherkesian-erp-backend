import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Achado, LIMITES_DA_AUDITORIA, PedidoAuditado, auditarPedido, contar, ordenar } from './auditoria';

/**
 * Busca no ERP o que as regras de auditoria.ts precisam — SÓ LEITURA.
 * Poucas idas ao banco (Neon pooled): pedidos com OPs e pilotos numa consulta,
 * depois expedições, notas e anomalias de todos os pedidos de uma vez.
 */
@Injectable()
export class AuditoriaEquipeService {
  constructor(private readonly prisma: PrismaService) {}

  private async montar(empresaId: number, where: Record<string, unknown>): Promise<PedidoAuditado[]> {
    const pedidos = await this.prisma.pedido.findMany({
      where: { empresaId, ...where },
      select: {
        id: true, numero: true, etapa: true, prazoEntrega: true, ordemCompraCliente: true, ocArquivoNome: true,
        cliente: { select: { nome: true } },
        ops: {
          select: {
            numero: true, status: true, piloto: true, pilotoLiberado: true, entregaPrev: true, quantidadeConcluida: true,
            baixaSemEtiqueta: true, baixaMotivo: true, etiquetasComposicao: { select: { devidas: true, impressas: true } },
          },
        },
      },
      orderBy: { id: 'desc' },
      take: 400,
    });
    if (!pedidos.length) return [];
    const ids = pedidos.map((p) => p.id);
    const [exps, notas, anoms] = await Promise.all([
      this.prisma.expedicao.findMany({
        where: { pedidoId: { in: ids } },
        select: {
          id: true, numero: true, pedidoId: true, conferenciaStatus: true, pecas: true, pecasConferidas: true, conferidoPor: true,
          dataSaida: true, nf: true, motivoAvulsa: true, canhotoImg: true, rastreio: true, rastreioTransp: true, transportadora: true,
        },
      }),
      this.prisma.notaFiscal.findMany({
        where: { empresaId, pedidoId: { in: ids } },
        select: { numero: true, pedidoId: true, expedicaoId: true, status: true, tipo: true, emitidaEm: true, motivo: true },
      }),
      this.prisma.anomalia.findMany({
        where: { empresaId, pedidoId: { in: ids } },
        select: { numero: true, pedidoId: true, titulo: true, gravidade: true, status: true, prazo: true },
      }),
    ]);
    return pedidos.map((p) => ({
      numero: p.numero,
      etapa: String(p.etapa),
      clienteNome: p.cliente?.nome ?? '',
      prazoEntrega: p.prazoEntrega,
      ordemCompraCliente: p.ordemCompraCliente,
      temArquivoOc: !!p.ocArquivoNome,
      ops: p.ops.map((o) => ({
        numero: o.numero, status: String(o.status), piloto: o.piloto, pilotoLiberado: o.pilotoLiberado, entregaPrev: o.entregaPrev,
        quantidadeConcluida: o.quantidadeConcluida, baixaSemEtiqueta: o.baixaSemEtiqueta, baixaMotivo: o.baixaMotivo, etiquetas: o.etiquetasComposicao,
      })),
      expedicoes: exps.filter((e) => e.pedidoId === p.id).map((e) => ({
        id: e.id, numero: e.numero, conferenciaStatus: e.conferenciaStatus, pecas: e.pecas, pecasConferidas: e.pecasConferidas,
        conferidoPor: e.conferidoPor, dataSaida: e.dataSaida, nf: e.nf, motivoAvulsa: e.motivoAvulsa,
        canhotoImg: !!e.canhotoImg, rastreio: !!(e.rastreio || e.rastreioTransp), transportadora: e.transportadora,
      })),
      notas: notas.filter((n) => n.pedidoId === p.id).map((n) => ({
        numero: n.numero, expedicaoId: n.expedicaoId, status: String(n.status), tipo: n.tipo, emitidaEm: n.emitidaEm, motivo: n.motivo,
      })),
      anomalias: anoms.filter((a) => a.pedidoId === p.id),
    }));
  }

  /** Um pedido (PV123 ou 123). */
  async pedido(empresaId: number, referencia: string, hoje = new Date()) {
    const ref = String(referencia || '').trim().toUpperCase().replace(/\s+/g, '');
    const numero = /^\d+(-\d+)?$/.test(ref) ? `PV${ref}` : ref;
    const [p] = await this.montar(empresaId, { numero });
    if (!p) return { erro: `Não achei o pedido ${numero}.` };
    const achados = ordenar(auditarPedido(p, hoje));
    return {
      pedido: p.numero, cliente: p.clienteNome, etapa: p.etapa,
      ops: p.ops.length, expedicoes: p.expedicoes.length, notas: p.notas.length,
      totais: contar(achados),
      achados: achados.map(({ pedido: _p, ...a }) => a),
      semAchados: !achados.length ? 'Nenhum achado nas checagens automáticas (isso NÃO quer dizer conforme).' : undefined,
      limites: LIMITES_DA_AUDITORIA,
    };
  }

  /**
   * Pedidos em andamento + concluídos nos últimos `dias` (pela data do pedido).
   * Devolve no máximo `limite` achados (críticos primeiro) e os totais de tudo.
   */
  async geral(empresaId: number, opts: { dias?: number; limite?: number; severidade?: string } = {}, hoje = new Date()) {
    const dias = Math.min(Math.max(Number(opts.dias) || 60, 7), 365);
    const desde = new Date(hoje.getTime() - dias * 86_400_000);
    const pedidos = await this.montar(empresaId, {
      OR: [
        { etapa: { in: ['aprovado', 'piloto', 'material', 'compra', 'producao', 'estoque', 'expedicao', 'parcial'] } },
        { etapa: 'concluido', data: { gte: desde } },
      ],
    });
    let todos: Achado[] = [];
    for (const p of pedidos) todos.push(...auditarPedido(p, hoje).map((a) => ({ ...a, cliente: p.clienteNome }) as Achado & { cliente: string }));
    todos = ordenar(todos);
    const sev = String(opts.severidade || '');
    const filtrados = sev === 'critico' || sev === 'alerta' || sev === 'info' ? todos.filter((a) => a.severidade === sev) : todos.filter((a) => a.severidade !== 'info');
    const limite = Math.min(Math.max(Number(opts.limite) || 40, 5), 120);
    const porRegra: Record<string, number> = {};
    for (const a of todos) porRegra[a.regra] = (porRegra[a.regra] ?? 0) + 1;
    return {
      pedidosAuditados: pedidos.length,
      janela: `pedidos em andamento + concluídos desde ${desde.toISOString().slice(0, 10)}`,
      totais: contar(todos),
      porRegra,
      pedidosComCritico: [...new Set(todos.filter((a) => a.severidade === 'critico').map((a) => a.pedido))].length,
      achados: filtrados.slice(0, limite),
      cortados: Math.max(0, filtrados.length - limite),
      limites: LIMITES_DA_AUDITORIA,
    };
  }
}
