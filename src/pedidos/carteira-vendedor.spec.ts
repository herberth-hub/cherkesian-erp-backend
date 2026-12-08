/**
 * PEDIDO × CARTEIRA DO VENDEDOR.
 *
 * A lista de pedidos do vendedor era filtrada; as rotas por id, não. Bastava
 * trocar o número na URL: `GET /pedidos/57` abria o pedido do colega com itens,
 * preço e OC anexada, e `PATCH`, `/aprovar`, `/cancelar` e `DELETE` também
 * respondiam. Aqui fica preso o que foi decidido em 08/12/2026:
 *
 *   • fora da carteira → "não encontrado" (o mesmo erro de um id que não existe);
 *   • dentro da carteira → abre, edita, aprova e cancela;
 *   • excluir → nunca, nem na carteira;
 *   • comissão do pedido → vem do cadastro do cliente, não do formulário dele.
 */
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PedidosService } from './pedidos.service';
import { AuthUser } from '../auth/auth.types';

const SABRINA = { sub: 15, nome: 'Sabrina Campos', usuario: 'sabrina', acesso: 'vendedor', empresaId: 1 } as AuthUser;
const ADMIN = { sub: 1, nome: 'Herberth Cherkesian', usuario: 'admin', acesso: 'total', empresaId: 1 } as AuthUser;
const COMERCIAL = { sub: 7, nome: 'Marcello', usuario: 'marcello', acesso: 'comercial', empresaId: 1 } as AuthUser;

/** Carteira da Sabrina = cliente 10. Cliente 20 = carteira da Rita. */
const CLIENTES = [
  { id: 10, empresaId: 1, nome: 'METALRENS', representante: 'SABRINA CAMPOS', comissaoPercent: 3, comissaoComImposto: false, clienteNovo: false },
  { id: 20, empresaId: 1, nome: 'CLIENTE DA RITA', representante: 'RITA', comissaoPercent: 5, comissaoComImposto: true, clienteNovo: false },
];
const PEDIDOS: Record<number, Record<string, unknown>> = {
  // da carteira dela (cliente 10), lançado pelo admin
  50: { id: 50, numero: 'PV50', empresaId: 1, clienteId: 10, vendedorId: null, criadoPor: 'admin', etapa: 'orcamento', status: 'Orçamento', bonificacao: false, comissaoRepresentante: 'SABRINA CAMPOS', comissaoPercent: 3, valorTotal: 100 },
  // do colega (cliente 20)
  57: { id: 57, numero: 'PV57', empresaId: 1, clienteId: 20, vendedorId: 99, criadoPor: 'rita', etapa: 'orcamento', status: 'Orçamento', bonificacao: false, comissaoRepresentante: 'RITA', comissaoPercent: 5, valorTotal: 900 },
};

function servico() {
  const escritas: Array<{ op: string; id?: number; data?: Record<string, unknown> }> = [];
  const achar = (id: number) => {
    const p = PEDIDOS[id];
    return p ? { ...p, itens: [], ops: [], pilotos: [], cliente: { id: p.clienteId, nome: 'x', fantasia: null } } : null;
  };
  const prisma = {
    pedido: {
      findUnique: ({ where }: { where: { id: number } }) => Promise.resolve(achar(where.id)),
      findFirst: ({ where }: { where: { id: number } }) => Promise.resolve(achar(where.id)),
      // `clientesDoRepresentante` lê os pedidos p/ montar a carteira por comissão/vendedorId
      findMany: () => Promise.resolve(Object.values(PEDIDOS).map((p) => ({ clienteId: p.clienteId, comissaoRepresentante: p.comissaoRepresentante, vendedorId: p.vendedorId, numero: p.numero }))),
      update: ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => {
        escritas.push({ op: 'pedido.update', id: where.id, data });
        return Promise.resolve({ ...achar(where.id), ...data, itens: [] });
      },
      create: ({ data }: { data: Record<string, unknown> }) => {
        escritas.push({ op: 'pedido.create', data });
        return Promise.resolve({ id: 900, ...data, itens: [] });
      },
      delete: ({ where }: { where: { id: number } }) => { escritas.push({ op: 'pedido.delete', id: where.id }); return Promise.resolve({}); },
    },
    cliente: {
      findMany: () => Promise.resolve(CLIENTES.map((c) => ({ id: c.id, representante: c.representante }))),
      findUnique: ({ where }: { where: { id: number } }) => Promise.resolve(CLIENTES.find((c) => c.id === where.id) ?? null),
    },
    contrato: { findMany: () => Promise.resolve([]) },
    notaFiscal: { findFirst: () => Promise.resolve(null), updateMany: () => Promise.resolve({ count: 0 }) },
    expedicao: { findFirst: () => Promise.resolve(null) },
    ordemCompra: { findMany: () => Promise.resolve([]) },
    oP: { findMany: () => Promise.resolve([]), updateMany: () => Promise.resolve({ count: 0 }), deleteMany: () => Promise.resolve({ count: 0 }) },
    piloto: { findMany: () => Promise.resolve([]), deleteMany: () => Promise.resolve({ count: 0 }) },
    produto: { findMany: () => Promise.resolve([]), findUnique: () => Promise.resolve(null) },
    pedidoItem: { deleteMany: () => Promise.resolve({ count: 0 }) },
    contaReceber: { deleteMany: () => Promise.resolve({ count: 0 }) },
    filial: { findFirst: () => Promise.resolve({ id: 1 }), findUnique: () => Promise.resolve({ id: 1, empresaId: 1 }) },
    log: { create: () => Promise.resolve({}) },
    $transaction: (cb: (tx: unknown) => Promise<unknown>) => cb(prisma),
  };
  const credito = { avaliarParaPedido: () => Promise.resolve({ permitido: true }) };
  const notificacoes = { criar: () => Promise.resolve() };
  const arquivos = { url: () => null, guardar: (v: string) => Promise.resolve(v) };
  const svc = new PedidosService(prisma as never, credito as never, notificacoes as never, arquivos as never, {} as never);
  // Numeração e filial não são o assunto aqui.
  Object.assign(svc as unknown as Record<string, unknown>, {
    gerarNumeroPedido: () => Promise.resolve('PV900'),
    resolverFilial: () => Promise.resolve(1),
  });
  return { svc, escritas };
}

const DTO = (over: Record<string, unknown> = {}) => ({
  clienteId: 10, itens: [{ descricao: 'Camisa polo', quantidade: 10, valorUnit: 10 }], ocArquivo: 'arq:oc.pdf', ...over,
}) as never;

describe('vendedor × pedido FORA da carteira (id do colega)', () => {
  it('abrir: não encontrado', async () => {
    const { svc } = servico();
    await expect(svc.findOne(57, 1, SABRINA)).rejects.toThrow(NotFoundException);
    await expect(svc.parciais(57, 1, SABRINA)).rejects.toThrow(NotFoundException);
  });

  it('editar, observação, bonificação: não encontrado — e nada é gravado', async () => {
    const { svc, escritas } = servico();
    await expect(svc.update(57, DTO({ clienteId: 20 }), 1, SABRINA)).rejects.toThrow(NotFoundException);
    await expect(svc.atualizarObs(57, { obs: 'x' }, 1, SABRINA)).rejects.toThrow(NotFoundException);
    await expect(svc.definirBonificacao(57, 1, true, SABRINA)).rejects.toThrow(NotFoundException);
    expect(escritas).toEqual([]);
  });

  it('aprovar e cancelar: não encontrado — o pedido do colega fica como estava', async () => {
    const { svc, escritas } = servico();
    await expect(svc.aprovar(57, 1, SABRINA)).rejects.toThrow(NotFoundException);
    await expect(svc.cancelar(57, 1, 'sabrina', SABRINA)).rejects.toThrow(NotFoundException);
    expect(escritas).toEqual([]);
  });

  it('o erro é IGUAL ao de um pedido que não existe (não revela que o do colega existe)', async () => {
    const { svc } = servico();
    const fora = await svc.findOne(57, 1, SABRINA).catch((e: Error) => e.message);
    const inexistente = await svc.findOne(58, 1, SABRINA).catch((e: Error) => e.message);
    expect(String(fora).replace('57', 'N')).toBe(String(inexistente).replace('58', 'N'));
  });

  it('não "empurra" um pedido dela para o cliente do colega', async () => {
    const { svc, escritas } = servico();
    await expect(svc.update(50, DTO({ clienteId: 20 }), 1, SABRINA)).rejects.toThrow(NotFoundException);
    expect(escritas).toEqual([]);
  });
});

describe('vendedor × pedido DA carteira', () => {
  it('abre', async () => {
    const { svc } = servico();
    await expect(svc.findOne(50, 1, SABRINA)).resolves.toMatchObject({ numero: 'PV50' });
  });

  it('aprova o orçamento', async () => {
    const { svc, escritas } = servico();
    await svc.aprovar(50, 1, SABRINA);
    expect(escritas[0]).toMatchObject({ op: 'pedido.update', id: 50, data: { status: 'Aprovado' } });
  });

  it('cancela', async () => {
    const { svc, escritas } = servico();
    await svc.cancelar(50, 1, 'sabrina', SABRINA);
    expect(escritas[0]).toMatchObject({ op: 'pedido.update', id: 50, data: { etapa: 'cancelado' } });
  });

  it('NÃO exclui — nem o da carteira dela', async () => {
    const { svc, escritas } = servico();
    await expect(svc.remove(50, 1, SABRINA)).rejects.toThrow(ForbiddenException);
    expect(escritas).toEqual([]);
  });

  it('edita, mas a comissão do pedido não muda pela mão dela', async () => {
    const { svc, escritas } = servico();
    await svc.update(50, DTO({ comissaoRepresentante: 'SABRINA CAMPOS', comissaoPercent: 50 }), 1, SABRINA);
    const data = escritas.find((e) => e.op === 'pedido.update')!.data!;
    expect(data.comissaoPercent).toBeUndefined(); // undefined = Prisma não toca no campo
    expect(data.comissaoRepresentante).toBeUndefined();
  });

  it('orçamento novo: representante, % e base vêm do CADASTRO do cliente, não do formulário', async () => {
    const { svc, escritas } = servico();
    await svc.create(DTO({ comissaoRepresentante: 'SABRINA CAMPOS', comissaoPercent: 50, comissaoComImposto: true }), 1, 'sabrina', 15, SABRINA);
    const data = escritas.find((e) => e.op === 'pedido.create')!.data!;
    expect(data.comissaoPercent).toBe(3);
    expect(data.comissaoRepresentante).toBe('SABRINA CAMPOS');
    expect(data.comissaoComImposto).toBe(false);
  });
});

describe('os outros perfis não mudaram', () => {
  it('admin e comercial abrem, aprovam e cancelam qualquer pedido', async () => {
    for (const user of [ADMIN, COMERCIAL]) {
      const { svc, escritas } = servico();
      await expect(svc.findOne(57, 1, user)).resolves.toMatchObject({ numero: 'PV57' });
      await svc.aprovar(57, 1, user);
      await svc.cancelar(57, 1, user.usuario, user);
      expect(escritas.map((e) => e.id)).toEqual([57, 57]);
    }
  });

  it('admin exclui e define a comissão do pedido', async () => {
    const { svc, escritas } = servico();
    await svc.remove(57, 1, ADMIN);
    expect(escritas.some((e) => e.op === 'pedido.delete' && e.id === 57)).toBe(true);

    const s2 = servico();
    await s2.svc.update(57, DTO({ clienteId: 20, comissaoRepresentante: 'RITA', comissaoPercent: 7 }), 1, ADMIN);
    expect(s2.escritas.find((e) => e.op === 'pedido.update')!.data).toMatchObject({ comissaoPercent: 7, comissaoRepresentante: 'RITA' });
  });

  it('chamada interna (sem usuário) continua passando', async () => {
    const { svc } = servico();
    await expect(svc.findOne(57, 1)).resolves.toMatchObject({ numero: 'PV57' });
  });
});
