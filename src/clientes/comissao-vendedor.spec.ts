/**
 * O VENDEDOR NÃO DEFINE A PRÓPRIA COMISSÃO NO CADASTRO DO CLIENTE.
 *
 * `Cliente.comissaoPercent` é o % que o pedido herda e que vira comissão quando
 * a venda é quitada. O formulário do cliente mostrava o campo ao vendedor e a
 * API gravava o que viesse. Decisão de 08/12/2026: % e base são da administração.
 */
import { ClientesService } from './clientes.service';
import { AuthUser } from '../auth/auth.types';

const SABRINA = { sub: 15, nome: 'Sabrina Campos', usuario: 'sabrina', acesso: 'vendedor', empresaId: 1 } as AuthUser;
const ADMIN = { sub: 1, nome: 'Herberth Cherkesian', usuario: 'admin', acesso: 'total', empresaId: 1 } as AuthUser;

const servico = () => {
  const gravados: Array<Record<string, unknown>> = [];
  const prisma = {
    cliente: {
      create: ({ data }: { data: Record<string, unknown> }) => { gravados.push(data); return Promise.resolve({ id: 999, ...data }); },
      update: ({ data }: { data: Record<string, unknown> }) => { gravados.push(data); return Promise.resolve({ id: 10, ...data }); },
      findUnique: () => Promise.resolve({ id: 10, empresaId: 1, nome: 'METALRENS', representante: 'Sabrina Campos', comissaoPercent: 3 }),
      findMany: () => Promise.resolve([{ id: 10, representante: 'Sabrina Campos' }]),
    },
    contrato: { findMany: () => Promise.resolve([]) },
    pedido: { findMany: () => Promise.resolve([]) },
  };
  return { svc: new ClientesService(prisma as never, {} as never), gravados };
};

describe('% de comissão no cadastro do cliente', () => {
  it('vendedor edita o cliente, mas o % e a base da comissão não mudam', async () => {
    const { svc, gravados } = servico();
    await svc.update(10, { nome: 'METALRENS LTDA', comissaoPercent: 50, comissaoComImposto: true } as never, 1, SABRINA);
    expect(gravados[0].nome).toBe('METALRENS LTDA');
    expect(gravados[0].comissaoPercent).toBeUndefined(); // undefined = Prisma não toca no campo
    expect(gravados[0].comissaoComImposto).toBeUndefined();
  });

  it('vendedor cadastra cliente novo sem escolher a própria comissão', async () => {
    const { svc, gravados } = servico();
    await svc.create({ nome: 'NOVO', comissaoPercent: 50, comissaoComImposto: true } as never, 1, SABRINA);
    expect(gravados[0].comissaoPercent).toBeUndefined();
    expect(gravados[0].comissaoComImposto).toBeUndefined();
    expect(gravados[0].representante).toBe('Sabrina Campos'); // a carteira continua nascendo certa
  });

  it('admin continua definindo', async () => {
    const { svc, gravados } = servico();
    await svc.update(10, { comissaoPercent: 4, comissaoComImposto: true } as never, 1, ADMIN);
    await svc.create({ nome: 'NOVO', comissaoPercent: 6 } as never, 1, ADMIN);
    expect(gravados[0]).toMatchObject({ comissaoPercent: 4, comissaoComImposto: true });
    expect(gravados[1].comissaoPercent).toBe(6);
  });
});
