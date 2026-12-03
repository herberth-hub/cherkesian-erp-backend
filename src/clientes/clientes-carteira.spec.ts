/**
 * Cliente novo cadastrado por VENDEDOR tem de nascer na carteira dele.
 *
 * O caso real de 02/12/2026: a Sabrina cadastrou a METALRENS quatro vezes. Cada
 * cadastro gravava `representante: null`, a carteira é montada por esse campo, e
 * o cliente sumia da lista — ela não via nem o que tinha acabado de criar, então
 * tentava de novo. Daí os quatro registros duplicados.
 */
import { ClientesService } from './clientes.service';
import { AuthUser } from '../auth/auth.types';

const SABRINA = { sub: 15, nome: 'Sabrina Campos', usuario: 'sabrina', acesso: 'vendedor', empresaId: 1 } as AuthUser;
const ADMIN = { sub: 1, nome: 'Herberth Cherkesian', usuario: 'admin', acesso: 'total', empresaId: 1 } as AuthUser;

const servico = () => {
  const criados: Array<Record<string, unknown>> = [];
  const atualizados: Array<Record<string, unknown>> = [];
  const prisma = {
    cliente: {
      create: ({ data }: { data: Record<string, unknown> }) => { criados.push(data); return Promise.resolve({ id: 999, ...data }); },
      update: ({ data }: { data: Record<string, unknown> }) => { atualizados.push(data); return Promise.resolve({ id: 10, ...data }); },
      findUnique: () => Promise.resolve({ id: 10, empresaId: 1, nome: 'METALRENS', representante: 'Sabrina Campos' }),
      findMany: () => Promise.resolve([{ id: 10, representante: 'Sabrina Campos' }]),
    },
    contrato: { findMany: () => Promise.resolve([]) },
    pedido: { findMany: () => Promise.resolve([]) },
  };
  return { svc: new ClientesService(prisma as never, {} as never), criados, atualizados };
};

describe('cadastro de cliente × carteira do vendedor', () => {
  it('vendedor: o cliente nasce com ELE como representante, mesmo com o campo em branco', async () => {
    const { svc, criados } = servico();
    await svc.create({ nome: 'METALRENS' } as never, 1, SABRINA);
    expect(criados[0].representante).toBe('Sabrina Campos');
  });

  it('vendedor não cadastra cliente na carteira do colega', async () => {
    const { svc, criados } = servico();
    await svc.create({ nome: 'METALRENS', representante: 'RITA' } as never, 1, SABRINA);
    expect(criados[0].representante).toBe('Sabrina Campos');
  });

  it('admin continua mandando no campo — inclusive deixando vazio', async () => {
    const { svc, criados } = servico();
    await svc.create({ nome: 'METALRENS', representante: 'RITA' } as never, 1, ADMIN);
    expect(criados[0].representante).toBe('RITA');
    await svc.create({ nome: 'OUTRO' } as never, 1, ADMIN);
    expect(criados[1].representante).toBeUndefined();
  });

  it('sem usuário (chamada interna) nada muda', async () => {
    const { svc, criados } = servico();
    await svc.create({ nome: 'METALRENS', representante: 'RITA' } as never, 1);
    expect(criados[0].representante).toBe('RITA');
  });

  it('vendedor não tira o cliente da própria carteira ao editar', async () => {
    const { svc, atualizados } = servico();
    await svc.update(10, { nome: 'METALRENS LTDA', representante: '' } as never, 1, SABRINA);
    expect(atualizados[0].representante).toBeUndefined(); // mantém o que está gravado
  });

  it('admin reatribui a conta normalmente', async () => {
    const { svc, atualizados } = servico();
    await svc.update(10, { nome: 'METALRENS LTDA', representante: 'RITA' } as never, 1, ADMIN);
    expect(atualizados[0].representante).toBe('RITA');
  });
});
