/**
 * TRAVA DO VENDEDOR — a porta de cada registro, não só o filtro da lista.
 *
 * O perfil `vendedor` sempre teve a LISTA de pedidos filtrada pela carteira.
 * Mas abrir, editar, aprovar, cancelar e excluir iam direto pelo id, e a tela
 * de Comissões deixava lançar, pagar e apagar. Quem soubesse o id do pedido
 * do colega entrava; quem recebia comissão marcava a própria como paga.
 *
 * As funções daqui são a base das travas espalhadas pelos serviços — se uma
 * delas afrouxar, todas afrouxam juntas.
 */
import { ForbiddenException } from '@nestjs/common';
import { clienteEhDaCarteira, negarAoVendedor, pedidoEhDaCarteira } from './carteira';
import { ACESSO_AREAS, perfilPodeAcessar } from './acesso.config';
import { AuthUser } from '../../auth/auth.types';

const SABRINA = { sub: 15, nome: 'Sabrina Campos', usuario: 'sabrina', acesso: 'vendedor', empresaId: 1 } as AuthUser;
const ADMIN = { sub: 1, nome: 'Herberth Cherkesian', usuario: 'admin', acesso: 'total', empresaId: 1 } as AuthUser;
const COMERCIAL = { sub: 7, nome: 'Marcello', usuario: 'marcello', acesso: 'comercial', empresaId: 1 } as AuthUser;

/** Carteira da Sabrina = cliente 10. O cliente 20 é da Rita. */
const prisma = {
  cliente: { findMany: () => Promise.resolve([{ id: 10, representante: 'SABRINA CAMPOS' }, { id: 20, representante: 'RITA' }]) },
  contrato: { findMany: () => Promise.resolve([]) },
  pedido: { findMany: () => Promise.resolve([]) },
} as never;

describe('o pedido é da carteira do vendedor?', () => {
  it('cliente da carteira: sim', async () => {
    await expect(pedidoEhDaCarteira(prisma, SABRINA, { clienteId: 10 })).resolves.toBe(true);
  });

  it('cliente de outro vendedor: NÃO — mesmo sabendo o id', async () => {
    await expect(pedidoEhDaCarteira(prisma, SABRINA, { clienteId: 20, vendedorId: 99, criadoPor: 'rita' })).resolves.toBe(false);
  });

  it('pedido que ele mesmo lançou ou que está atribuído a ele conta (é o critério da lista)', async () => {
    await expect(pedidoEhDaCarteira(prisma, SABRINA, { clienteId: 20, criadoPor: 'sabrina' })).resolves.toBe(true);
    await expect(pedidoEhDaCarteira(prisma, SABRINA, { clienteId: 20, vendedorId: 15 })).resolves.toBe(true);
  });

  it('quem não é vendedor não é limitado', async () => {
    await expect(pedidoEhDaCarteira(prisma, ADMIN, { clienteId: 20 })).resolves.toBe(true);
    await expect(pedidoEhDaCarteira(prisma, COMERCIAL, { clienteId: 20 })).resolves.toBe(true);
    await expect(clienteEhDaCarteira(prisma, COMERCIAL, 20)).resolves.toBe(true);
  });

  it('cliente: só os da carteira', async () => {
    await expect(clienteEhDaCarteira(prisma, SABRINA, 10)).resolves.toBe(true);
    await expect(clienteEhDaCarteira(prisma, SABRINA, 20)).resolves.toBe(false);
  });
});

describe('ação que não é do vendedor', () => {
  it('barra o vendedor com 403 e diz o que foi barrado', () => {
    expect(() => negarAoVendedor(SABRINA, 'excluir pedido')).toThrow(ForbiddenException);
    expect(() => negarAoVendedor(SABRINA, 'excluir pedido')).toThrow(/excluir pedido/);
  });

  it('não barra os outros perfis nem a chamada interna (sem usuário)', () => {
    expect(() => negarAoVendedor(ADMIN, 'excluir pedido')).not.toThrow();
    expect(() => negarAoVendedor(COMERCIAL, 'excluir pedido')).not.toThrow();
    expect(() => negarAoVendedor(undefined, 'excluir pedido')).not.toThrow();
  });
});

describe('Painel de TV', () => {
  it('vendedor não tem a área `tv` — é a fila de produção da fábrica inteira', () => {
    expect(perfilPodeAcessar('vendedor', 'tv')).toBe(false);
    expect(ACESSO_AREAS.vendedor).not.toContain('tv');
  });

  it('quem já tinha continua tendo', () => {
    for (const perfil of ['comercial', 'producao', 'chao', 'financeiro'] as const) {
      expect(perfilPodeAcessar(perfil, 'tv')).toBe(true);
    }
  });

  it('expedição saiu da TV em 10/12/2026 — o perfil passou a ver só estoque e expedição', () => {
    expect(perfilPodeAcessar('expedicao', 'tv')).toBe(false);
  });

  it('vendedor não perdeu o que é dele', () => {
    for (const area of ['dashboard', 'vendas', 'crm', 'clientes', 'comissoes', 'medidas', 'anomalias'] as const) {
      expect(perfilPodeAcessar('vendedor', area)).toBe(true);
    }
  });
});
