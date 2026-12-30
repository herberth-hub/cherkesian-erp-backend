import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export type EtapaAquisicao = { texto: string; feito: boolean };

export type DadosAquisicao = {
  ano?: number;
  titulo?: string;
  categoria?: string;
  modalidade?: string;
  valor?: number | null;
  entrada?: number | null;
  prazo?: string | null;
  dataAlvo?: string | null;
  status?: string;
  detalhes?: string | null;
  etapas?: EtapaAquisicao[] | null;
  dependeDeId?: number | null;
};

export const CATEGORIAS = ['veiculo', 'imovel', 'maquina', 'obra', 'outro'] as const;
export const MODALIDADES = ['consorcio', 'a_vista', 'financiamento', 'estudo'] as const;
export const STATUS = ['planejado', 'em_andamento', 'adquirido', 'adiado', 'cancelado'] as const;

/**
 * Quanto o plano tira do CAIXA da empresa. Consórcio: o lance (as parcelas
 * dependem da administradora e entram quando a carta for contratada). Estudo:
 * nada ainda. Os demais: o valor do bem. Nulo = não cotado — fica de fora do
 * total e a tela avisa, em vez de somar um número inventado.
 */
export function desembolsoPrevisto(p: { modalidade: string; valor: Prisma.Decimal | number | null; entrada: Prisma.Decimal | number | null }): number | null {
  if (p.modalidade === 'estudo') return null;
  const v = p.modalidade === 'consorcio' ? p.entrada : p.valor;
  return v == null ? null : Number(v);
}

/**
 * CFOP que NÃO é venda: bonificação/brinde/doação (x910) e remessa de entrega
 * futura (x117 — a receita já entrou na nota de faturamento). Nota com vários
 * CFOPs ("5102/5101") só sai se TODOS forem desses.
 */
export function cfopEhVenda(cfop: string | null | undefined): boolean {
  const partes = String(cfop ?? '').split(/[\/,;\s]+/).map((c) => c.trim()).filter(Boolean);
  if (!partes.length) return true;
  return partes.some((c) => !/^[1-7](910|117)$/.test(c));
}

/** Mês civil de Brasília (a nota emitida às 22h do dia 31 é do mês 31, não do seguinte). */
export function mesBrasil(d: Date): string {
  return new Date(d.getTime() - 3 * 3600000).toISOString().slice(0, 7);
}

/** Média, mediana, mínimo, máximo, desvio-padrão (amostral) e coeficiente de variação. */
export function estatistica(valores: number[]) {
  const n = valores.length;
  if (!n) return { meses: 0, media: 0, mediana: 0, minimo: 0, maximo: 0, desvio: 0, cv: 0 };
  const ord = [...valores].sort((a, b) => a - b);
  const media = valores.reduce((s, v) => s + v, 0) / n;
  const mediana = n % 2 ? ord[(n - 1) / 2] : (ord[n / 2 - 1] + ord[n / 2]) / 2;
  const desvio = n > 1 ? Math.sqrt(valores.reduce((s, v) => s + (v - media) ** 2, 0) / (n - 1)) : 0;
  const r2 = (v: number) => Number(v.toFixed(2));
  return { meses: n, media: r2(media), mediana: r2(mediana), minimo: r2(ord[0]), maximo: r2(ord[n - 1]), desvio: r2(desvio), cv: media ? Number((desvio / media).toFixed(4)) : 0 };
}

@Injectable()
export class AquisicoesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Faturamento REAL por mês (NF-e de venda autorizadas emitidas pelo ERP), base
   * da visão "quanto a empresa precisa guardar/lucrar para os planos". O lucro
   * NÃO sai daqui: o custeio do ERP não fecha margem, então a margem é premissa
   * informada pelo dono na tela.
   *
   * Entram na média só meses FECHADOS e completos: sai o mês corrente e o
   * primeiro mês com nota (o ERP começou a emitir no meio dele). Até 12 meses.
   */
  async capacidade(empresaId: number, agora = new Date()) {
    const notas = await this.prisma.notaFiscal.findMany({
      where: { empresaId, status: 'autorizada', tipo: 'venda' },
      select: { valor: true, emitidaEm: true, cfop: true },
    });
    const porMes = new Map<string, { valor: number; notas: number }>();
    for (const n of notas) {
      if (!cfopEhVenda(n.cfop)) continue;
      const k = mesBrasil(n.emitidaEm);
      const m = porMes.get(k) ?? { valor: 0, notas: 0 };
      m.valor += Number(n.valor);
      m.notas += 1;
      porMes.set(k, m);
    }
    const mesAtual = mesBrasil(agora);
    const chaves = [...porMes.keys()].sort();
    const serie: { mes: string; valor: number; notas: number; naMedia: boolean; motivo?: string }[] = [];
    if (chaves.length) {
      // todos os meses do primeiro com nota até o atual, inclusive os sem venda (valem zero)
      let [a, m] = chaves[0].split('-').map(Number);
      const [aF, mF] = mesAtual.split('-').map(Number);
      while (a < aF || (a === aF && m <= mF)) {
        const k = `${a}-${String(m).padStart(2, '0')}`;
        const v = porMes.get(k) ?? { valor: 0, notas: 0 };
        const motivo = k === mesAtual ? 'mês em andamento' : k === chaves[0] ? 'início do ERP (mês incompleto)' : undefined;
        serie.push({ mes: k, valor: Number(v.valor.toFixed(2)), notas: v.notas, naMedia: !motivo, ...(motivo ? { motivo } : {}) });
        m += 1;
        if (m > 12) { m = 1; a += 1; }
      }
    }
    const fechados = serie.filter((s) => s.naMedia).slice(-12);
    const usados = new Set(fechados.map((s) => s.mes));
    for (const s of serie) if (s.naMedia && !usados.has(s.mes)) { s.naMedia = false; s.motivo = 'fora dos últimos 12 meses'; }
    return {
      mesAtual,
      serie,
      base: estatistica(fechados.map((s) => s.valor)),
      fonte: 'NF-e de venda autorizadas emitidas pelo ERP (sem bonificação nem remessa de entrega futura). Não inclui o que foi faturado fora do ERP.',
    };
  }

  async listar(empresaId: number, ano: number) {
    const planos = await this.prisma.planoAquisicao.findMany({
      where: { empresaId, ano },
      orderBy: [{ dataAlvo: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
    });
    const lista = planos.map((p) => ({ ...p, desembolso: desembolsoPrevisto(p) }));
    const ativos = lista.filter((p) => p.status !== 'cancelado');
    const semValor = ativos.filter((p) => p.modalidade !== 'estudo' && p.desembolso == null).map((p) => p.titulo);
    return {
      ano,
      planos: lista,
      resumo: {
        qtd: ativos.length,
        adquiridos: ativos.filter((p) => p.status === 'adquirido').length,
        valorBens: Number(ativos.reduce((s, p) => s + Number(p.valor ?? 0), 0).toFixed(2)),
        desembolso: Number(ativos.reduce((s, p) => s + (p.desembolso ?? 0), 0).toFixed(2)),
        semValor,
      },
    };
  }

  private normalizar(d: DadosAquisicao, parcial: boolean): Prisma.PlanoAquisicaoUncheckedUpdateInput {
    const out: Prisma.PlanoAquisicaoUncheckedUpdateInput = {};
    if (d.titulo !== undefined) {
      const t = String(d.titulo ?? '').trim();
      if (!t) throw new BadRequestException('Informe o nome do plano.');
      out.titulo = t.slice(0, 160);
    } else if (!parcial) throw new BadRequestException('Informe o nome do plano.');
    if (d.categoria !== undefined || !parcial) {
      const c = d.categoria ?? 'outro';
      if (!CATEGORIAS.includes(c as never)) throw new BadRequestException('Categoria inválida.');
      out.categoria = c;
    }
    if (d.modalidade !== undefined || !parcial) {
      const m = d.modalidade ?? 'a_vista';
      if (!MODALIDADES.includes(m as never)) throw new BadRequestException('Forma de aquisição inválida.');
      out.modalidade = m;
    }
    if (d.status !== undefined) {
      if (!STATUS.includes(d.status as never)) throw new BadRequestException('Situação inválida.');
      out.status = d.status;
    }
    const dinheiro = (v: number | null | undefined, nome: string) => {
      if (v == null) return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new BadRequestException(`${nome} inválido.`);
      return new Prisma.Decimal(n.toFixed(2));
    };
    if (d.valor !== undefined) out.valor = dinheiro(d.valor, 'Valor');
    if (d.entrada !== undefined) out.entrada = dinheiro(d.entrada, 'Lance/entrada');
    if (d.ano !== undefined) {
      const a = Number(d.ano);
      if (!Number.isInteger(a) || a < 2020 || a > 2100) throw new BadRequestException('Ano inválido.');
      out.ano = a;
    }
    if (d.prazo !== undefined) out.prazo = d.prazo ? String(d.prazo).trim().slice(0, 80) || null : null;
    if (d.dataAlvo !== undefined) {
      if (d.dataAlvo && Number.isNaN(new Date(d.dataAlvo).getTime())) throw new BadRequestException('Data-alvo inválida.');
      out.dataAlvo = d.dataAlvo ? new Date(d.dataAlvo) : null;
    }
    if (d.detalhes !== undefined) out.detalhes = d.detalhes ? String(d.detalhes).trim().slice(0, 4000) || null : null;
    if (d.etapas !== undefined) {
      const et = (d.etapas ?? [])
        .map((e) => ({ texto: String(e?.texto ?? '').trim().slice(0, 200), feito: !!e?.feito }))
        .filter((e) => e.texto)
        .slice(0, 40);
      out.etapas = et.length ? (et as unknown as Prisma.InputJsonValue) : Prisma.DbNull;
    }
    if (d.dependeDeId !== undefined) out.dependeDeId = d.dependeDeId ? Number(d.dependeDeId) : null;
    return out;
  }

  async criar(empresaId: number, d: DadosAquisicao) {
    const dados = this.normalizar(d, false);
    return this.prisma.planoAquisicao.create({
      data: { ...(dados as Prisma.PlanoAquisicaoUncheckedCreateInput), empresaId, ano: (dados.ano as number) ?? new Date().getFullYear() + 1 },
    });
  }

  private async doDono(id: number, empresaId: number) {
    const p = await this.prisma.planoAquisicao.findUnique({ where: { id } });
    if (!p || p.empresaId !== empresaId) throw new NotFoundException(`Plano ${id} não encontrado.`);
    return p;
  }

  async editar(id: number, empresaId: number, d: DadosAquisicao) {
    await this.doDono(id, empresaId);
    if (d.dependeDeId != null && Number(d.dependeDeId) === id) throw new BadRequestException('Um plano não pode depender dele mesmo.');
    return this.prisma.planoAquisicao.update({ where: { id }, data: this.normalizar(d, true) });
  }

  async excluir(id: number, empresaId: number) {
    await this.doDono(id, empresaId);
    await this.prisma.planoAquisicao.updateMany({ where: { empresaId, dependeDeId: id }, data: { dependeDeId: null } });
    await this.prisma.planoAquisicao.delete({ where: { id } });
    return { removido: true, id };
  }
}
