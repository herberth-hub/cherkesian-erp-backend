/**
 * Nota a prazo SEMPRE sai com o parcelamento (regra do Herberth, 28/12/2026).
 *
 * A Socred/FIDC antecipa título por parcela. As NFs 2906, 2908, 2910 e 2911
 * saíram com "A COMBINAR" ou só com as datas, e precisaram de carta de
 * correção para a antecipação. Aqui: o texto traz parcela, valor e
 * vencimento; forma sem prazo é barrada antes de transmitir; e a nota de um
 * despacho que já lançou títulos usa as parcelas reais desses títulos.
 */
import { BadRequestException } from '@nestjs/common';
import { NfeService } from './nfe.service';

type Priv = {
  parcelamentoTxt: (d?: Array<{ data_vencimento: string; valor: number }>) => string | undefined;
  exigirParcelamento: (p: string | null | undefined, f: string | null | undefined, d: unknown[] | undefined) => void;
  duplicatasDePedido: (f: string | null | undefined, v: number) => { duplicatas?: Array<{ data_vencimento: string; valor: number }>; venctoTxt?: string };
  cobrancaDosTitulosDoDespacho: (e: number, p: number | null, n: string, v: number) => Promise<{ duplicatas: Array<{ data_vencimento: string; valor: number }>; venctoTxt?: string } | null>;
};

function svc(titulos: Array<{ valor: number; vencimento: Date }> = []) {
  const prisma = { contaReceber: { findMany: () => Promise.resolve(titulos) } };
  return new NfeService(prisma as never, { get: () => undefined } as never, {} as never) as unknown as Priv;
}

const daqui = (dias: number) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + dias); return d; };

describe('parcelamento na nota', () => {
  it('cada parcela sai com número, valor e vencimento', () => {
    const t = svc().parcelamentoTxt([
      { data_vencimento: '2027-01-15', valor: 1470 },
      { data_vencimento: '2027-01-30', valor: 1470 },
      { data_vencimento: '2027-02-14', valor: 1470 },
    ]);
    expect(t).toBe('PARCELAMENTO: parcela 1/3 R$ 1.470,00 venc. 15/01/2027; parcela 2/3 R$ 1.470,00 venc. 30/01/2027; parcela 3/3 R$ 1.470,00 venc. 14/02/2027');
  });

  it('a forma 30/45/60 vira 3 parcelas no texto da nota', () => {
    const c = svc().duplicatasDePedido('30/45/60 dias', 4053);
    expect(c.duplicatas).toHaveLength(3);
    expect(c.venctoTxt).toMatch(/^PARCELAMENTO: parcela 1\/3 R\$ 1\.351,00 venc\. \d{2}\/\d{2}\/\d{4}; parcela 2\/3 .*; parcela 3\/3 R\$ 1\.351,00 venc\./);
  });

  it('"A COMBINAR" (o caso da 2908 e da 2911) é barrado antes de transmitir', () => {
    const s = svc();
    const c = s.duplicatasDePedido('Á COMBINAR', 13923);
    expect(() => s.exigirParcelamento('PV116', 'Á COMBINAR', c.duplicatas)).toThrow(BadRequestException);
    expect(() => s.exigirParcelamento('PV116', '', undefined)).toThrow(/em branco/);
  });

  it('à vista passa sem parcela', () => {
    const s = svc();
    for (const f of ['À vista', 'a vista no PIX', 'Depósito antecipado', 'Cartão de crédito']) {
      expect(() => s.exigirParcelamento('PV1', f, undefined)).not.toThrow();
    }
  });

  it('despacho que já lançou títulos: a nota usa as parcelas reais deles', async () => {
    const s = svc([{ valor: 700, vencimento: daqui(30) }, { valor: 692, vencimento: daqui(60) }]);
    const c = await s.cobrancaDosTitulosDoDespacho(1, 147, 'EXP-0123', 1392);
    expect(c?.duplicatas.map((d) => d.valor)).toEqual([700, 692]);
    expect(c?.venctoTxt).toMatch(/parcela 1\/2 R\$ 700,00 .*parcela 2\/2 R\$ 692,00/);
  });

  it('títulos que não somam a nota, ou já vencidos, não viram duplicata', async () => {
    expect(await svc([{ valor: 500, vencimento: daqui(30) }]).cobrancaDosTitulosDoDespacho(1, 147, 'EXP-1', 1392)).toBeNull();
    expect(await svc([{ valor: 1392, vencimento: daqui(-3) }]).cobrancaDosTitulosDoDespacho(1, 147, 'EXP-1', 1392)).toBeNull();
    expect(await svc([{ valor: 1392, vencimento: daqui(5) }]).cobrancaDosTitulosDoDespacho(1, null, 'EXP-1', 1392)).toBeNull();
  });
});
