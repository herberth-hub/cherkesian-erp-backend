/**
 * EXPEDIR ITEM DE PRODUÇÃO SEM OP SÓ COM SENHA.
 *
 * PV205 (Santa Rita, 18/12/2026): o "Gerar OP" recusou por falta de piloto e,
 * 18 s depois, o pedido foi expedido direto — 63 jalecos saíram sem OP, sem
 * baixa de tecido e sem custo. Desde 22/12/2026 a expedição pela tela exige
 * OP (ou peça pronta em estoque); sem isso, a senha de liberação do admin.
 */
import { ConflictException, ForbiddenException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { ExpedicoesService } from './expedicoes.service';

type Cen = {
  tipo?: string;
  ops?: Array<{ produtoId: number | null }>;
  pecas?: number;
  hash?: string | null;
};

function montar(c: Cen) {
  const logs: Array<{ acao: string }> = [];
  const pedido = {
    id: 278, numero: 'PV205', empresaId: 1, etapa: 'aprovado', pedidoPaiId: null,
    itens: [{ id: 1, produtoId: 393, descricao: 'JALECO OXFORD', quantidade: 3, quantidadeExpedida: 0 }],
  };
  const prisma = {
    pedido: {
      findUnique: jest.fn(async () => pedido),
      findMany: jest.fn(async () => [{ id: 278 }]),
    },
    produto: { findMany: jest.fn(async () => [{ id: 393, codigo: 'PRD-JAL-0027', tipo: c.tipo ?? 'producao', componentes: null }]) },
    oP: { findMany: jest.fn(async () => c.ops ?? []) },
    unidadeEstoque: { count: jest.fn(async () => c.pecas ?? 0) },
    empresa: {
      findUnique: jest.fn(async () => ({ senhaLiberaExpedicao: c.hash ?? null })),
      update: jest.fn(async () => ({})),
    },
    log: { create: jest.fn(async ({ data }: { data: { acao: string } }) => { logs.push(data); return data; }) },
  };
  const svc = new ExpedicoesService(prisma as never, {} as never, {} as never);
  return { svc, prisma, logs };
}

const exigir = (svc: ExpedicoesService, senha?: string, usuario = 'israel') =>
  (svc as unknown as { exigirOpOuSenha: (p: number, e: number, l: object) => Promise<void> })
    .exigirOpOuSenha(278, 1, { usuario, senha });

describe('expedição sem OP', () => {
  it('item de produção sem OP e sem peça: pede a senha (409 EXPEDICAO_SEM_OP)', async () => {
    const { svc } = montar({});
    await expect(exigir(svc)).rejects.toBeInstanceOf(ConflictException);
    await exigir(svc).catch((e: ConflictException) => {
      expect((e.getResponse() as { codigo: string }).codigo).toBe('EXPEDICAO_SEM_OP');
    });
  });

  it('com OP do produto: passa sem senha', async () => {
    const { svc } = montar({ ops: [{ produtoId: 393 }] });
    await expect(exigir(svc)).resolves.toBeUndefined();
  });

  it('com peça pronta em estoque cobrindo o saldo: passa sem senha', async () => {
    const { svc } = montar({ pecas: 3 });
    await expect(exigir(svc)).resolves.toBeUndefined();
  });

  it('estoque cobre só parte: continua pedindo a senha', async () => {
    const { svc } = montar({ pecas: 2 });
    await expect(exigir(svc)).rejects.toBeInstanceOf(ConflictException);
  });

  it('revenda não precisa de OP', async () => {
    const { svc } = montar({ tipo: 'revenda' });
    await expect(exigir(svc)).resolves.toBeUndefined();
  });

  it('senha certa libera e fica no log; errada é 403 e também fica no log', async () => {
    const hash = await bcrypt.hash('teste-123', 4);
    const { svc, logs } = montar({ hash });
    await expect(exigir(svc, 'errada')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(exigir(svc, 'teste-123')).resolves.toBeUndefined();
    expect(logs.map((l) => l.acao)).toEqual([
      'Senha de liberação ERRADA (expedição sem OP)',
      'Expedição liberada SEM OP (senha)',
    ]);
  });

  it('senha ainda não cadastrada: 403 explicando onde cadastrar', async () => {
    const { svc } = montar({ hash: null });
    await expect(exigir(svc, 'qualquer')).rejects.toThrow(/ainda não foi cadastrada/);
  });

  it('5 erros seguidos bloqueiam o usuário, mesmo com a senha certa', async () => {
    const hash = await bcrypt.hash('teste-123', 4);
    const { svc } = montar({ hash });
    for (let i = 0; i < 5; i++) await exigir(svc, 'x').catch(() => undefined);
    await expect(exigir(svc, 'teste-123')).rejects.toThrow(/Muitas tentativas/);
    // outro usuário não é afetado
    await expect(exigir(svc, 'teste-123', 'outro')).resolves.toBeUndefined();
  });

  it('cadastro guarda só o hash e recusa senha curta', async () => {
    const { svc, prisma } = montar({});
    await expect(svc.definirSenhaLiberacao(1, '12', 'admin')).rejects.toThrow(/4 a 32/);
    await svc.definirSenhaLiberacao(1, 'teste-123', 'admin');
    const gravado = (prisma.empresa.update.mock.calls[0] as unknown as [{ data: { senhaLiberaExpedicao: string } }])[0].data.senhaLiberaExpedicao;
    expect(gravado).not.toContain('teste-123');
    expect(await bcrypt.compare('teste-123', gravado)).toBe(true);
  });
});
