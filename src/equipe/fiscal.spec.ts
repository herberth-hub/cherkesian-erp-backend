import { FiscalEquipeService } from './fiscal.service';

/** Bia prepara a NF; só uma pessoa com permissão confirma; nada de nota duplicada ou maior que o embalado. */
describe('equipe: robô fiscal', () => {
  function montar(opts: { caixas?: Array<{ pecas: number; tipo?: string }>; nf?: string | null; conferidas?: number; status?: string }) {
    const exp = { id: 250, numero: 'EXP-0217', pedidoId: 135, clienteId: 89, pecas: 306, pecasConferidas: opts.conferidas ?? 306, conferenciaStatus: opts.status ?? 'conferindo', nf: opts.nf ?? null, caixas: opts.caixas ?? [{ pecas: 150, tipo: 'fardo' }, { pecas: 156, tipo: 'fardo' }] };
    const prisma = {
      cliente: { findMany: jest.fn(async () => [{ id: 89 }]), findUnique: jest.fn(async () => ({ nome: 'SANEPAV', cnpjCpf: '12345678000190', municipio: 'PORTO FELIZ', uf: 'SP' })) },
      pedido: { findFirst: jest.fn(async () => ({ id: 135, numero: 'PV116' })), findUnique: jest.fn(async () => ({ numero: 'PV116', filialId: 3, valorFrete: 0, clienteUnidadeId: null })) },
      expedicao: { findMany: jest.fn(async () => [{ id: 250, numero: 'EXP-0217', nf: exp.nf }]), findFirst: jest.fn(async () => ({ id: 250 })), findUnique: jest.fn(async () => exp) },
      notaFiscal: { findFirst: jest.fn(async () => null) },
      filial: { findUnique: jest.fn(async () => ({ nome: 'HC QUALITY', nfeAmbiente: 'producao' })), findFirst: jest.fn() },
      clienteUnidade: { findUnique: jest.fn() },
    };
    const emitidas: unknown[] = [];
    const nfe = { emitir: jest.fn(async (...a: unknown[]) => { emitidas.push(a); return { id: 9, numero: '1/002908', status: 'autorizada' }; }), consultar: jest.fn() };
    const embalagens = { pesoDaExpedicao: jest.fn(async () => ({
      itens: [{ descricao: 'CAMISETA', cor: 'VERDE', quantidade: 153, valorUnit: 43, grade: { M: 100, P: 53 } }, { descricao: 'CALCA', cor: 'VERDE', quantidade: 153, valorUnit: 48, grade: { M: 100, P: 53 } }],
      valor: 13923, volumes: 2, pesoBruto: 110.7, pendencias: [],
    })) };
    const svc = new FiscalEquipeService(prisma as never, nfe as never, embalagens as never);
    return { svc, emitidas };
  }
  const dono = { sub: 1, usuario: 'admin', nome: 'Herberth', acesso: 'total', empresaId: 1 } as never;
  const vendedor = { sub: 5, usuario: 'eng', nome: 'Fulano', acesso: 'producao', empresaId: 1 } as never;

  it('prepara com resumo e código; só emite com confirmação de quem pode', async () => {
    const { svc, emitidas } = montar({});
    const r = await svc.preparar(1, 'PV116', '-100');
    expect(r.ok).toBe(true);
    expect(r.resumo).toContain('306 peças');
    expect(r.resumo).toContain('R$ 13.923,00');
    expect(r.resumo).toContain('2 Fardo');
    expect(emitidas).toHaveLength(0);

    expect((await svc.confirmar('0000', dono, '-100')).texto).toContain('Não tenho NF preparada');
    expect((await svc.confirmar(r.codigo!, dono, '-999')).texto).toContain('outra conversa');
    expect((await svc.confirmar(r.codigo!, vendedor, '-100')).texto).toContain('não emite NF');
    expect(emitidas).toHaveLength(0);

    const ok = await svc.confirmar(r.codigo!, dono, '-100');
    expect(ok.texto).toContain('1/002908 AUTORIZADA');
    expect(emitidas).toHaveLength(1);
    expect(emitidas[0]).toEqual([250, 1, 'admin', expect.objectContaining({ volumes: 2, especie: 'Fardo', pesoBruto: 110.7 })]);
    expect((await svc.confirmar(r.codigo!, dono, '-100')).texto).toContain('Não tenho NF preparada'); // vale uma vez
  });

  it('não emite nota maior que o embalado nem segunda nota', async () => {
    const a = await montar({ caixas: [{ pecas: 100 }] }).svc.preparar(1, 'EXP-0217', '-100');
    expect(a.ok).toBe(false);
    expect(a.erro).toContain('os volumes montados levam 100 peças e a nota levaria 306');
    const b = await montar({ nf: '1/002907' }).svc.preparar(1, 'PV116', '-100');
    expect(b.ok).toBe(false);
    expect(b.erro).toContain('1/002907');
  });
});
