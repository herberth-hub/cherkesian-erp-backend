/**
 * ANOMALIA EM PEDIDO DE OUTRA CARTEIRA.
 *
 * A tela de Anomalias resolvia o número digitado para um id — e, quando o
 * número não batia, pegava o PRIMEIRO pedido da lista. A API aceitava qualquer
 * `pedidoId` da empresa. A tela foi corrigida; aqui fica a trava do lado da
 * API: vendedor só abre anomalia em pedido (ou cliente) da carteira dele.
 */
import { BadRequestException } from '@nestjs/common';
import { AnomaliasService } from './anomalias.service';
import { AuthUser } from '../auth/auth.types';

const SABRINA = { sub: 15, nome: 'Sabrina Campos', usuario: 'sabrina', acesso: 'vendedor', empresaId: 1 } as AuthUser;
const COMERCIAL = { sub: 7, nome: 'Marcello', usuario: 'marcello', acesso: 'comercial', empresaId: 1 } as AuthUser;

const PEDIDOS: Record<number, { id: number; clienteId: number; vendedorId: number | null; criadoPor: string }> = {
  50: { id: 50, clienteId: 10, vendedorId: null, criadoPor: 'admin' }, // carteira da Sabrina
  57: { id: 57, clienteId: 20, vendedorId: 99, criadoPor: 'rita' },    // carteira da Rita
};

function servico() {
  const criadas: Array<Record<string, unknown>> = [];
  const prisma = {
    pedido: {
      findFirst: ({ where }: { where: { id: number } }) => Promise.resolve(PEDIDOS[where.id] ?? null),
      findMany: () => Promise.resolve([]),
    },
    cliente: { findMany: () => Promise.resolve([{ id: 10, representante: 'SABRINA CAMPOS', nome: 'METALRENS', fantasia: null }, { id: 20, representante: 'RITA', nome: 'OUTRO', fantasia: null }]) },
    contrato: { findMany: () => Promise.resolve([]) },
    anomalia: {
      findMany: () => Promise.resolve([]),
      create: ({ data }: { data: Record<string, unknown> }) => { criadas.push(data); return Promise.resolve({ id: 1, ...data, eventos: [] }); },
    },
  };
  const svc = new AnomaliasService(prisma as never, { criar: () => Promise.resolve() } as never, { guardar: (v: string) => Promise.resolve(v), url: () => null } as never);
  // Aviso às áreas e montagem da resposta não são o assunto aqui.
  Object.assign(svc as unknown as Record<string, unknown>, { avisar: () => Promise.resolve(), montar: (a: unknown) => a });
  return { svc, criadas };
}

const DTO = (over: Record<string, unknown>) => ({ tipo: 'troca', titulo: 'Troca de tamanho', descricao: '4 camisas M no lugar de G', ...over }) as never;

describe('abrir anomalia × carteira do vendedor', () => {
  it('pedido do colega: recusa com o mesmo erro de pedido inexistente, e não grava', async () => {
    const { svc, criadas } = servico();
    await expect(svc.criar(DTO({ pedidoId: 57 }), SABRINA)).rejects.toThrow(BadRequestException);
    const fora = await svc.criar(DTO({ pedidoId: 57 }), SABRINA).catch((e: Error) => e.message);
    const inexistente = await svc.criar(DTO({ pedidoId: 999 }), SABRINA).catch((e: Error) => e.message);
    expect(fora).toBe(inexistente);
    expect(criadas).toEqual([]);
  });

  it('cliente do colega, sem pedido: recusa', async () => {
    const { svc, criadas } = servico();
    await expect(svc.criar(DTO({ clienteId: 20 }), SABRINA)).rejects.toThrow(BadRequestException);
    expect(criadas).toEqual([]);
  });

  it('pedido da carteira: registra, com o cliente vindo do pedido', async () => {
    const { svc, criadas } = servico();
    await svc.criar(DTO({ pedidoId: 50 }), SABRINA);
    expect(criadas[0]).toMatchObject({ pedidoId: 50, clienteId: 10 });
  });

  it('comercial registra em qualquer pedido', async () => {
    const { svc, criadas } = servico();
    await svc.criar(DTO({ pedidoId: 57 }), COMERCIAL);
    expect(criadas[0]).toMatchObject({ pedidoId: 57, clienteId: 20 });
  });
});
