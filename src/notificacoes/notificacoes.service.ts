import { Injectable, Logger } from '@nestjs/common';
import { Acesso, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ACESSO_AREAS, ALL_AREAS, Area } from '../common/rbac/acesso.config';
import { escopoCarteira } from '../common/rbac/carteira';
import { AuthUser } from '../auth/auth.types';

type CriarDto = {
  tipo: string;
  areas: Area[];
  titulo: string;
  mensagem: string;
  refTipo?: string | null;
  refId?: number | null;
};

/** Quantos dias uma notificação continua "pendente" (exigindo ciência) se ninguém deu OK. */
const JANELA_DIAS = 7;

@Injectable()
export class NotificacoesService {
  private readonly logger = new Logger(NotificacoesService.name);
  constructor(private readonly prisma: PrismaService) {}

  /** Áreas que o perfil enxerga (null = todas, perfil `total`). */
  private areasDoPerfil(acesso: Acesso): readonly Area[] | null {
    const a = ACESSO_AREAS[acesso];
    return a === ALL_AREAS ? null : a;
  }

  /**
   * Cria uma notificação dirigida a áreas. NUNCA lança para não quebrar o fluxo de
   * negócio (criar pedido/OP) — em erro, apenas registra no log.
   */
  async criar(empresaId: number, dto: CriarDto): Promise<void> {
    try {
      await this.prisma.notificacao.create({
        data: {
          empresaId,
          tipo: dto.tipo,
          areas: (dto.areas ?? []) as unknown as Prisma.InputJsonValue,
          titulo: dto.titulo.slice(0, 200),
          mensagem: dto.mensagem.slice(0, 1000),
          refTipo: dto.refTipo ?? null,
          refId: dto.refId ?? null,
        },
      });
    } catch (e) {
      this.logger.warn(`Falha ao criar notificação (${dto.tipo}): ${(e as Error).message}`);
    }
  }

  /**
   * Vendedor só recebe tarefa de cliente da carteira dele.
   *
   * O filtro por ÁREA não basta: `pedido_novo` é disparado para a área `vendas`,
   * que todo vendedor enxerga — então a Sabrina via no pop-up os pedidos
   * aprovados da empresa inteira (INTS, Consigaz…), que não são dela. Aqui a
   * notificação é amarrada ao cliente pela referência (`refTipo`/`refId`) e só
   * passa se esse cliente estiver na carteira.
   *
   * O que não dá para amarrar a um cliente fica DE FORA para o vendedor: é
   * melhor não mostrar uma tarefa do que mostrar a de outra carteira. Nenhum
   * outro perfil é afetado (`escopoCarteira` devolve `limitado: false`).
   */
  private async filtrarCarteira<T extends { refTipo: string | null; refId: number | null }>(
    lista: T[],
    user: AuthUser,
  ): Promise<T[]> {
    const esc = await escopoCarteira(this.prisma, user);
    if (!esc.limitado || !lista.length) return lista;
    const dela = new Set(esc.clienteIds);

    const refsDe = (tipo: string): number[] => [
      ...new Set(lista.filter((n) => n.refTipo === tipo && n.refId).map((n) => n.refId as number)),
    ];

    const anomaliaIds = refsDe('anomalia');
    const anomalias = anomaliaIds.length
      ? await this.prisma.anomalia.findMany({
          where: { id: { in: anomaliaIds } },
          select: { id: true, clienteId: true, pedidoId: true },
        })
      : [];

    // Pedidos citados direto + os que vêm pela anomalia (que às vezes só traz o pedido).
    const pedidoIds = [
      ...new Set([...refsDe('pedido'), ...anomalias.map((a) => a.pedidoId).filter((x): x is number => !!x)]),
    ];
    const pedidos = pedidoIds.length
      ? await this.prisma.pedido.findMany({ where: { id: { in: pedidoIds } }, select: { id: true, clienteId: true } })
      : [];

    const clienteDoPedido = new Map(pedidos.map((p) => [p.id, p.clienteId]));
    const clienteDaAnomalia = new Map(
      anomalias.map((a) => [a.id, a.clienteId ?? (a.pedidoId ? clienteDoPedido.get(a.pedidoId) ?? null : null)]),
    );

    return lista.filter((n) => {
      if (!n.refId) return false;
      const cli =
        n.refTipo === 'pedido'
          ? clienteDoPedido.get(n.refId) ?? null
          : n.refTipo === 'anomalia'
            ? clienteDaAnomalia.get(n.refId) ?? null
            : null;
      return cli !== null && dela.has(cli);
    });
  }

  /**
   * Notificações que ESTE usuário ainda não deu ciência, dentro da janela, cujas
   * áreas-alvo o perfil dele enxerga (perfil `total` vê todas) — e, para o
   * perfil `vendedor`, só as da carteira dele.
   */
  async pendentes(user: AuthUser) {
    const desde = new Date(Date.now() - JANELA_DIAS * 24 * 60 * 60 * 1000);
    const recentes = await this.prisma.notificacao.findMany({
      where: { empresaId: user.empresaId, criadoEm: { gte: desde } },
      orderBy: { criadoEm: 'desc' },
      take: 100,
      include: { ciencias: { where: { usuarioId: user.sub }, select: { id: true } } },
    });
    const areasUsuario = this.areasDoPerfil(user.acesso); // null = todas
    const podeVer = (areas: unknown): boolean => {
      if (areasUsuario === null) return true; // perfil total
      const arr = Array.isArray(areas) ? (areas as string[]) : [];
      if (!arr.length) return false;
      return arr.some((a) => (areasUsuario as readonly string[]).includes(a));
    };
    const visiveis = recentes.filter((n) => n.ciencias.length === 0 && podeVer(n.areas));
    const daCarteira = await this.filtrarCarteira(visiveis, user);
    return daCarteira
      .map((n) => ({
        id: n.id,
        tipo: n.tipo,
        titulo: n.titulo,
        mensagem: n.mensagem,
        refTipo: n.refTipo,
        refId: n.refId,
        criadoEm: n.criadoEm,
      }));
  }

  /** Registra a ciência do usuário (idempotente). */
  async marcarCiente(id: number, user: AuthUser): Promise<{ ok: true }> {
    const n = await this.prisma.notificacao.findUnique({ where: { id }, select: { empresaId: true } });
    if (n && n.empresaId === user.empresaId) {
      await this.prisma.notificacaoCiencia.upsert({
        where: { notificacaoId_usuarioId: { notificacaoId: id, usuarioId: user.sub } },
        create: { notificacaoId: id, usuarioId: user.sub },
        update: {},
      });
    }
    return { ok: true };
  }

  /** Marca ciência de TODAS as pendentes do usuário de uma vez. */
  async marcarTodas(user: AuthUser): Promise<{ ok: true; total: number }> {
    const pend = await this.pendentes(user);
    for (const p of pend) await this.marcarCiente(p.id, user);
    return { ok: true, total: pend.length };
  }
}
