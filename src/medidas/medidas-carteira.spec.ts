/**
 * FICHA DE MEDIDAS × CARTEIRA.
 *
 * A tela trazia para o vendedor as fichas de TODOS os clientes — nome, cargo e
 * medidas dos funcionários de empresas que não são da carteira dele — e deixava
 * editar e apagar qualquer uma pelo id. A ficha segue a mesma regra do cliente.
 */
import { NotFoundException } from '@nestjs/common';
import { MedidasService } from './medidas.service';
import { AuthUser } from '../auth/auth.types';

const SABRINA = { sub: 15, nome: 'Sabrina Campos', usuario: 'sabrina', acesso: 'vendedor', empresaId: 1 } as AuthUser;
const PRODUCAO = { sub: 4, nome: 'Thaís', usuario: 'thais', acesso: 'producao', empresaId: 1 } as AuthUser;

const FICHAS = [
  { id: 1, empresaId: 1, clienteId: 10, colaborador: 'Ana' },   // cliente da Sabrina
  { id: 2, empresaId: 1, clienteId: 20, colaborador: 'Bruno' }, // cliente da Rita
];

function servico() {
  const escritas: string[] = [];
  const casa = (m: (typeof FICHAS)[number], w: Record<string, unknown>) => {
    const c = w.clienteId as number | { in: number[] } | undefined;
    if (c == null) return true;
    return typeof c === 'number' ? m.clienteId === c : c.in.includes(m.clienteId);
  };
  const prisma = {
    medida: {
      findMany: ({ where }: { where: Record<string, unknown> }) => Promise.resolve(FICHAS.filter((m) => casa(m, where))),
      findUnique: ({ where }: { where: { id: number } }) => Promise.resolve(FICHAS.find((m) => m.id === where.id) ?? null),
      create: () => { escritas.push('create'); return Promise.resolve({ id: 3 }); },
      update: ({ where }: { where: { id: number } }) => { escritas.push('update ' + where.id); return Promise.resolve({}); },
      delete: ({ where }: { where: { id: number } }) => { escritas.push('delete ' + where.id); return Promise.resolve({}); },
    },
    cliente: {
      findMany: () => Promise.resolve([{ id: 10, representante: 'SABRINA CAMPOS' }, { id: 20, representante: 'RITA' }]),
      findUnique: ({ where }: { where: { id: number } }) => Promise.resolve({ id: where.id, empresaId: 1 }),
    },
    contrato: { findMany: () => Promise.resolve([]) },
    pedido: { findMany: () => Promise.resolve([]) },
  };
  return { svc: new MedidasService(prisma as never), escritas };
}

describe('ficha de medidas × carteira do vendedor', () => {
  it('lista só as fichas dos clientes dela', async () => {
    const { svc } = servico();
    const lista = await svc.findAll(1, undefined, SABRINA);
    expect(lista.map((m) => m.id)).toEqual([1]);
  });

  it('pedir pelo clienteId do colega devolve vazio', async () => {
    const { svc } = servico();
    await expect(svc.findAll(1, 20, SABRINA)).resolves.toEqual([]);
    await expect(svc.findAll(1, 10, SABRINA)).resolves.toHaveLength(1);
  });

  it('não cria, não edita e não apaga ficha de cliente de outra carteira', async () => {
    const { svc, escritas } = servico();
    await expect(svc.create({ clienteId: 20, colaborador: 'X' } as never, 1, SABRINA)).rejects.toThrow(NotFoundException);
    await expect(svc.update(2, { colaborador: 'X' } as never, 1, SABRINA)).rejects.toThrow(NotFoundException);
    await expect(svc.remove(2, 1, SABRINA)).rejects.toThrow(NotFoundException);
    expect(escritas).toEqual([]);
  });

  it('na carteira dela, cria, edita e apaga', async () => {
    const { svc, escritas } = servico();
    await svc.create({ clienteId: 10, colaborador: 'X' } as never, 1, SABRINA);
    await svc.update(1, { colaborador: 'Y' } as never, 1, SABRINA);
    await svc.remove(1, 1, SABRINA);
    expect(escritas).toEqual(['create', 'update 1', 'delete 1']);
  });

  it('produção (e quem não é vendedor) continua vendo e editando todas', async () => {
    const { svc, escritas } = servico();
    await expect(svc.findAll(1, undefined, PRODUCAO)).resolves.toHaveLength(2);
    await svc.update(2, { colaborador: 'Z' } as never, 1, PRODUCAO);
    expect(escritas).toEqual(['update 2']);
  });
});
