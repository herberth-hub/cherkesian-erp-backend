/**
 * Conferir ANTES de gerar etiqueta de peça (PV284, 29/12/2026).
 *
 * A tela criava as peças no estoque e na expedição e SÓ DEPOIS registrava a
 * conclusão. Com a etiqueta de composição pendente a conclusão era recusada:
 * 132 peças nasceram e as OPs ficaram paradas na fase. Agora a tela chama a
 * conclusão com `simular` primeiro — mesma conferência, nada gravado.
 */
import { OpsService } from './ops.service';

function servico(impressas: number) {
  const estado = {
    id: 676, numero: 'OP-0369', empresaId: 1, pedidoId: 396, quantidade: 30,
    gradeTamanhos: { G: 8, M: 10, P: 4, GG: 8 }, gradeCortada: { G: 8, M: 10, P: 4, GG: 8 },
    gradeConcluida: null, quantidadeConcluida: 0,
    gradeFases: { Costura: { G: 8, M: 10, P: 4, GG: 8 } },
    status: 'em_producao', setorAtual: 'Costura', progresso: 75,
  };
  const update = jest.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ ...estado, ...data }));
  const prisma = {
    etiquetaComposicao: {
      findMany: () => Promise.resolve(['G', 'M', 'P', 'GG'].map((t) => ({ tamanho: t, devidas: 10, impressas }))),
    },
    oP: { findUnique: () => Promise.resolve(estado), update },
  };
  const svc = new OpsService(prisma as never, {} as never);
  (svc as unknown as { findOne: () => Promise<unknown> }).findOne = () => Promise.resolve(estado);
  return { svc, update };
}

describe('conclusão simulada', () => {
  it('recusa do mesmo jeito que a de verdade quando falta etiqueta de composição', async () => {
    const { svc, update } = servico(0);
    await expect(svc.concluirParcial(676, { G: 8 }, 1, { simular: true })).rejects.toThrow();
    expect(update).not.toHaveBeenCalled();
  });

  it('passando, não grava nada na OP', async () => {
    const { svc, update } = servico(10);
    const r = (await svc.concluirParcial(676, { G: 8, M: 10, P: 4, GG: 8 }, 1, { simular: true })) as unknown as { simulado: boolean; completou: boolean };
    expect(r.simulado).toBe(true);
    expect(r.completou).toBe(true);
    expect(update).not.toHaveBeenCalled();
  });
});
