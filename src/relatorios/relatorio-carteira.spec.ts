/**
 * RELATÓRIOS × CARTEIRA DO VENDEDOR.
 *
 * O botão "Relatório" da tela de Comissões (e os de Pedidos e Clientes) gera
 * PDF/Excel direto do banco. O RBAC do relatório é por ÁREA — e o vendedor tem
 * `vendas`, `clientes` e `comissoes`. Resultado: exportava os pedidos e os
 * clientes da empresa inteira e a comissão de todos os colegas.
 */
import { RelatoriosService } from './relatorios.service';
import { AuthUser } from '../auth/auth.types';

const SABRINA = { sub: 15, nome: 'Sabrina Campos', usuario: 'sabrina', acesso: 'vendedor', empresaId: 1 } as AuthUser;
const COMERCIAL = { sub: 7, nome: 'Marcello', usuario: 'marcello', acesso: 'comercial', empresaId: 1 } as AuthUser;

function servico() {
  const wheres: Record<string, Record<string, unknown>> = {};
  const anota = (nome: string) => ({ where }: { where: Record<string, unknown>; select?: unknown }) => { wheres[nome] = where; return Promise.resolve([]); };
  const prisma = {
    comissao: { findMany: anota('comissao') },
    pedido: {
      findMany: (args: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
        if (args.select?.comissaoRepresentante) return Promise.resolve([]); // leitura da carteira
        wheres.pedido = args.where;
        return Promise.resolve([]);
      },
    },
    cliente: {
      findMany: (args: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
        if (args.select?.representante) return Promise.resolve([{ id: 10, representante: 'SABRINA CAMPOS' }, { id: 20, representante: 'RITA' }]);
        wheres.cliente = args.where;
        return Promise.resolve([]);
      },
    },
    contrato: { findMany: () => Promise.resolve([]) },
  };
  return { svc: new RelatoriosService(prisma as never, {} as never), wheres };
}

/**
 * `dados` é a etapa comum a PDF e Excel (RBAC + filtros + consulta). Chamar por ela
 * prova o recorte sem montar a planilha — que não é o assunto e deixa o teste lento.
 */
const dados = (svc: RelatoriosService, tipo: string, user: AuthUser, filtros: Record<string, unknown>) =>
  (svc as unknown as { dados: (t: string, u: AuthUser, f: Record<string, unknown>) => Promise<unknown> }).dados(tipo, user, filtros);

describe('relatórios × carteira do vendedor', () => {
  it('comissões: vendedor exporta só as dele', async () => {
    const { svc, wheres } = servico();
    await dados(svc, 'comissoes', SABRINA, {});
    expect(wheres.comissao).toMatchObject({ empresaId: 1, vendedor: { equals: 'Sabrina Campos', mode: 'insensitive' } });
  });

  it('pedidos e bonificações: só a carteira (mesmo critério da lista de pedidos)', async () => {
    for (const tipo of ['pedidos', 'bonificacao']) {
      const { svc, wheres } = servico();
      await dados(svc, tipo, SABRINA, {});
      expect(wheres.pedido.OR).toEqual([{ clienteId: { in: [10] } }, { vendedorId: 15 }, { criadoPor: 'sabrina' }]);
    }
  });

  it('clientes: só os da carteira', async () => {
    const { svc, wheres } = servico();
    await dados(svc, 'clientes', SABRINA, {});
    expect(wheres.cliente).toMatchObject({ empresaId: 1, id: { in: [10] } });
  });

  it('comercial continua exportando tudo', async () => {
    const { svc, wheres } = servico();
    await dados(svc, 'comissoes', COMERCIAL, {});
    await dados(svc, 'pedidos', COMERCIAL, {});
    await dados(svc, 'clientes', COMERCIAL, {});
    expect(wheres.comissao).not.toHaveProperty('vendedor');
    expect(wheres.pedido).not.toHaveProperty('OR');
    expect(wheres.cliente).not.toHaveProperty('id');
  });
});
