import { ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthUser } from '../../auth/auth.types';

/**
 * CARTEIRA DO VENDEDOR — quem é cliente de quem.
 *
 * O perfil `vendedor` só pode ver o que é da carteira dele: clientes, pedidos,
 * anomalias, dashboard. Até out/2026 o escopo existia só em Pedidos e olhava
 * `Pedido.vendedorId` — campo que está VAZIO nos dados reais. Resultado: a
 * vendedora não via nenhum pedido na tela de Pedidos e via a empresa inteira no
 * dashboard, nas anomalias e no cadastro de clientes.
 *
 * Na prática a carteira é gravada por NOME, em três lugares:
 *   • `Cliente.representante`            (é o vínculo principal — 10 clientes dela)
 *   • `Contrato.vendedor`
 *   • `Pedido.comissaoRepresentante`
 * `Pedido.vendedorId` continua valendo quando preenchido; é o caminho novo.
 */

/** Normaliza nome p/ comparar: sem acento, sem espaço nas pontas, maiúsculo. */
const norm = (s: unknown): string =>
  String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();

export const ehVendedor = (user: AuthUser): boolean => user.acesso === 'vendedor';

/**
 * Ids dos clientes da carteira de UM representante, pelo nome (e, quando houver,
 * pelo `Pedido.vendedorId`). Separado de `clientesDaCarteira` porque o Painel do
 * Vendedor precisa montar a carteira de um nome qualquer — o dono abre o painel
 * da Sabrina sem estar logado como ela.
 */
export async function clientesDoRepresentante(
  prisma: PrismaService,
  empresaId: number,
  nome: string,
  vendedorId?: number | null,
): Promise<number[]> {
  const alvo = norm(nome);
  if (!alvo) return [];
  const [cls, cts, peds] = await Promise.all([
    prisma.cliente.findMany({ where: { empresaId }, select: { id: true, representante: true } }),
    prisma.contrato.findMany({ where: { empresaId }, select: { clienteId: true, vendedor: true } }),
    prisma.pedido.findMany({ where: { empresaId }, select: { clienteId: true, comissaoRepresentante: true, vendedorId: true } }),
  ]);
  const ids = new Set<number>();
  for (const c of cls) if (norm(c.representante) === alvo) ids.add(c.id);
  for (const c of cts) if (norm(c.vendedor) === alvo) ids.add(c.clienteId);
  for (const p of peds) {
    if ((vendedorId != null && p.vendedorId === vendedorId) || norm(p.comissaoRepresentante) === alvo) ids.add(p.clienteId);
  }
  return [...ids];
}

/** Ids dos clientes da carteira do vendedor. Vazio = carteira vazia (vê nada). */
export async function clientesDaCarteira(prisma: PrismaService, user: AuthUser): Promise<number[]> {
  return clientesDoRepresentante(prisma, user.empresaId, user.nome, user.sub);
}

/**
 * Escopo pronto p/ usar nos serviços. Para quem não é vendedor devolve
 * `{ limitado: false }` e nada muda — nenhum outro perfil é afetado.
 */
export async function escopoCarteira(
  prisma: PrismaService,
  user: AuthUser,
): Promise<{ limitado: boolean; clienteIds: number[] }> {
  if (!ehVendedor(user)) return { limitado: false, clienteIds: [] };
  return { limitado: true, clienteIds: await clientesDaCarteira(prisma, user) };
}

// ===========================================================================
// TRAVAS POR REGISTRO — a lista já era filtrada; a porta do registro, não
// ===========================================================================
/**
 * A LISTA de pedidos do vendedor sempre foi filtrada pela carteira, mas abrir,
 * editar, aprovar e cancelar iam direto pelo id: quem soubesse o número do
 * pedido do colega entrava. Filtro de lista não é controle de acesso — a porta
 * de cada registro precisa da mesma pergunta.
 *
 * Decisões do Herberth em 08/12/2026 (o que o vendedor faz no pedido):
 *   • abre, edita, aprova e cancela — só pedido da PRÓPRIA carteira;
 *   • NÃO exclui pedido e NÃO gera expedição (nem da carteira dele);
 *   • comissão é só consulta: não lança, não paga, não edita, não exclui, e não
 *     mexe no % nem no representante do cliente ou do pedido;
 *   • não tem Painel de TV (é a fila da fábrica inteira).
 */

/** O mínimo do pedido para decidir se ele é da carteira. */
export type PedidoParaCarteira = { clienteId: number; vendedorId?: number | null; criadoPor?: string | null };

/**
 * O pedido é do vendedor? MESMO critério da lista (`PedidosService.findAll`):
 * ele lançou, está atribuído a ele, ou o cliente é da carteira. Tem que ser o
 * mesmo — senão o pedido aparece na lista e dá "não encontrado" ao abrir.
 * Para quem não é vendedor a resposta é sempre sim.
 */
export async function pedidoEhDaCarteira(prisma: PrismaService, user: AuthUser, pedido: PedidoParaCarteira): Promise<boolean> {
  if (!ehVendedor(user)) return true;
  if (pedido.vendedorId != null && pedido.vendedorId === user.sub) return true;
  if (pedido.criadoPor && pedido.criadoPor === user.usuario) return true;
  return (await clientesDaCarteira(prisma, user)).includes(pedido.clienteId);
}

/** O cliente é da carteira do vendedor? Para os demais perfis, sempre sim. */
export async function clienteEhDaCarteira(prisma: PrismaService, user: AuthUser, clienteId: number): Promise<boolean> {
  if (!ehVendedor(user)) return true;
  return (await clientesDaCarteira(prisma, user)).includes(clienteId);
}

/**
 * Barra o perfil `vendedor` numa ação que não é dele (excluir pedido, expedir,
 * mexer em comissão). É 403 com o motivo — diferente do registro fora da
 * carteira, que responde "não encontrado" para não revelar que existe.
 */
export function negarAoVendedor(user: AuthUser | undefined | null, oQue: string): void {
  if (user && ehVendedor(user)) {
    throw new ForbiddenException(`O perfil de vendedor não pode ${oQue}. Peça ao comercial ou à administração.`);
  }
}
