/**
 * RETORNO PARCIAL DA FACÇÃO.
 *
 * A oficina devolve parte do pacote e emite nota só dessa parte (Cleuza: 92 de
 * 138 polos pretas). O ERP precisa:
 *  1. dar entrada só no que voltou e gerar conta a pagar só disso;
 *  2. deixar o saldo em facção, num kit novo do mesmo controle/OS;
 *  3. recusar devolução maior que o que o kit levou;
 *  4. continuar recebendo o kit inteiro como sempre quando não vem grade.
 */
import { BadRequestException } from '@nestjs/common';
import { KitsService } from './kits.service';

type Row = Record<string, unknown> & { id: number };

function banco() {
  const kits: Row[] = [{
    id: 1, empresaId: 1, codigo: 'KIT-20261224-000001', status: 'em_faccao', unificadoEmId: null,
    ordemProducao: 'OP-0349', opId: 656, pedidoId: 359, tamanho: 'P·M', grade: { P: 20, M: 30 },
    jogos: 50, pecasTotal: 50, faccaoId: 30, faccaoNome: '59.700.163 CLEUZA MARLI DE OLIVEIRA',
    controleFaccao: 'OS-20261224-0001', operacaoFaccao: 'Costura', custoMaoObra: 4.5, obs: null,
  }];
  const eventos: Row[] = [];
  const contas: Row[] = [];
  const prisma = {
    kit: {
      findUnique: ({ where }: { where: { id?: number; codigo?: string } }) =>
        Promise.resolve(kits.find((k) => (where.id != null ? k.id === where.id : k.codigo === where.codigo)) ?? null),
      count: ({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(where.status ? kits.filter((k) => k.status === where.status).length : kits.length),
      create: ({ data }: { data: Record<string, unknown> }) => { const n = { id: kits.length + 1, ...data } as Row; kits.push(n); return Promise.resolve({ ...n }); },
      update: ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => {
        const k = kits.find((x) => x.id === where.id)!; Object.assign(k, data); return Promise.resolve({ ...k });
      },
    },
    kitEvento: { create: ({ data }: { data: Row }) => { eventos.push(data); return Promise.resolve(data); } },
    contaPagar: {
      findFirst: ({ where }: { where: { referencia: string } }) => Promise.resolve(contas.find((c) => c.referencia === where.referencia) ?? null),
      create: ({ data }: { data: Row }) => { contas.push(data); return Promise.resolve(data); },
    },
    notaFiscal: { findFirst: () => Promise.resolve(null) },
    $transaction: (cb: (tx: unknown) => Promise<unknown>) => cb(prisma),
  };
  return { kits, eventos, contas, svc: new KitsService(prisma as never) };
}

describe('retorno parcial do kit da facção', () => {
  it('dá entrada só no que voltou, cobra só isso e deixa o saldo em facção', async () => {
    const { svc, kits, contas } = banco();
    const r = await svc.retornar({ codigo: 'KIT-20261224-000001', retornoNf: 'NFS-e 152', grade: { P: 20, M: 12 } } as never, 1, 'herberth');

    expect(kits[0]).toMatchObject({ status: 'retornado', grade: { P: 20, M: 12 }, pecasTotal: 32, jogos: 32, qtdRetornada: 32, tamanho: 'P·M' });
    expect(contas).toHaveLength(1);
    expect(contas[0].valor).toBe(144); // 32 × R$ 4,50 — não os 50 do pacote
    expect(r.saldo).toMatchObject({ pecas: 18, grade: { M: 18 } });
    expect(kits[1]).toMatchObject({
      status: 'em_faccao', grade: { M: 18 }, pecasTotal: 18, jogos: 18, tamanho: 'M',
      controleFaccao: 'OS-20261224-0001', ordemProducao: 'OP-0349', faccaoId: 30, custoMaoObra: 4.5,
    });
  });

  it('quando o saldo volta depois, cobra só o saldo', async () => {
    const { svc, kits, contas } = banco();
    const r = await svc.retornar({ codigo: 'KIT-20261224-000001', retornoNf: 'NFS-e 152', grade: { P: 20, M: 12 } } as never, 1, 'herberth');
    await svc.retornar({ codigo: r.saldo!.codigo, retornoNf: 'NFS-e 160' } as never, 1, 'herberth');
    expect(kits[1].status).toBe('retornado');
    expect(contas.map((c) => c.valor)).toEqual([144, 81]); // 32 + 18 = as 50 peças, sem cobrar em dobro
  });

  it('não aceita devolver mais do que o kit levou', async () => {
    const { svc } = banco();
    await expect(svc.retornar({ codigo: 'KIT-20261224-000001', retornoNf: 'x', grade: { M: 31 } } as never, 1, 'h'))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.retornar({ codigo: 'KIT-20261224-000001', retornoNf: 'x', grade: { GG: 1 } } as never, 1, 'h'))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('grade com tudo que foi = retorno inteiro, sem kit de saldo', async () => {
    const { svc, kits, contas } = banco();
    const r = await svc.retornar({ codigo: 'KIT-20261224-000001', retornoNf: 'x', grade: { P: 20, M: 30 } } as never, 1, 'h');
    expect(r.saldo).toBeNull();
    expect(kits).toHaveLength(1);
    expect(contas[0].valor).toBe(225);
  });

  it('sem grade continua recebendo o pacote inteiro', async () => {
    const { svc, kits, contas } = banco();
    await svc.retornar({ codigo: 'KIT-20261224-000001', retornoNf: 'x' } as never, 1, 'h');
    expect(kits).toHaveLength(1);
    expect(kits[0].pecasTotal).toBe(50);
    expect(contas[0].valor).toBe(225);
  });
});
