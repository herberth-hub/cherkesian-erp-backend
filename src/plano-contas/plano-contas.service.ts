import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PLANO_PADRAO, SUGESTOES_CATEGORIA } from './plano-padrao';
import {
  CONTA_JUROS_PAGOS,
  CONTA_JUROS_RECEBIDOS,
  CONTA_SEM_VINCULO,
  Lancamento,
  VinculoCategoria,
  compararCodigo,
  normalizarCategoria,
  paiDe,
  resolverCategoria,
  resumirDre,
  somarNaArvore,
  validarNovaConta,
} from './plano-contas.regras';

export type BaseLeitura = 'competencia' | 'caixa';

interface FiltroLeitura {
  de: string;
  ate: string;
  filialId?: number | null;
  base?: BaseLeitura;
}

const n = (v: unknown): number => Number(v ?? 0) || 0;
const r2 = (v: number): number => Math.round((v + Number.EPSILON) * 100) / 100;
/** Valor em reais do jeito que se lê no Brasil: R$ 1.234,56. */
const brl = (v: number): string => 'R$ ' + r2(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Notas que são receita. Remessa, devolução de compra e complemento não entram. */
const TIPO_NF_CONTA: Readonly<Record<string, string>> = {
  venda: '3.1.01',
  faturamento: '3.1.02',
  devolucao_venda: '3.9.01',
};

@Injectable()
export class PlanoContasService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Na primeira vez que a tela abre, grava a árvore padrão (cópia do plano do
   * CFO) e as sugestões de vínculo das categorias. Depois disso não mexe mais:
   * o que o financeiro editar fica como ele deixou.
   */
  private async garantirPadrao(empresaId: number): Promise<void> {
    const [contas, vinculos] = await Promise.all([
      this.prisma.planoConta.count({ where: { empresaId } }),
      this.prisma.planoContaCategoria.count({ where: { empresaId } }),
    ]);
    if (!contas) {
      await this.prisma.planoConta.createMany({
        skipDuplicates: true,
        data: PLANO_PADRAO.map((c) => ({
          empresaId,
          codigo: c.codigo,
          nome: c.nome,
          classe: c.classe,
          natureza: c.natureza,
          sintetica: !!c.sintetica,
          naoClassificado: !!c.naoClassificado,
          formula: c.formula ?? null,
          origem: 'padrao',
          criadoPor: 'sistema',
        })),
      });
    }
    if (!contas && !vinculos) {
      const linhas = new Map<string, { rotulo: string; contaCodigo: string; dependeDe: string | null }>();
      for (const s of SUGESTOES_CATEGORIA) {
        for (const g of s.grafias) {
          const chave = normalizarCategoria(g);
          if (chave && !linhas.has(chave)) linhas.set(chave, { rotulo: g, contaCodigo: s.conta, dependeDe: s.dependeDe ?? null });
        }
      }
      await this.prisma.planoContaCategoria.createMany({
        skipDuplicates: true,
        data: [...linhas].map(([chave, l]) => ({ empresaId, chave, ...l, situacao: 'sugerida', atualizadoPor: 'sistema' })),
      });
    }
  }

  private async carregar(empresaId: number) {
    await this.garantirPadrao(empresaId);
    const [contas, vinculos] = await Promise.all([
      this.prisma.planoConta.findMany({ where: { empresaId } }),
      this.prisma.planoContaCategoria.findMany({ where: { empresaId } }),
    ]);
    contas.sort((a, b) => compararCodigo(a.codigo, b.codigo));
    const mapa = new Map<string, VinculoCategoria>(vinculos.map((v) => [v.chave, v]));
    const lancaveis = new Set(contas.filter((c) => !c.sintetica && c.ativa).map((c) => c.codigo));
    return { contas, vinculos, mapa, lancavel: (codigo: string) => lancaveis.has(codigo) };
  }

  /** Árvore + categorias em uso com o vínculo de cada uma. */
  async painel(empresaId: number) {
    const { contas, mapa, lancavel } = await this.carregar(empresaId);
    const [titulos, recorrentes] = await Promise.all([
      this.prisma.contaPagar.groupBy({ by: ['categoria'], where: { empresaId }, _count: true, _sum: { valor: true, pago: true } }),
      this.prisma.contaRecorrente.groupBy({ by: ['categoria'], where: { empresaId, ativa: true }, _count: true }),
    ]);
    const nomeConta = new Map(contas.map((c) => [c.codigo, c.nome]));
    const porChave = new Map<string, { chave: string; grafias: string[]; titulos: number; valor: number; aberto: number; recorrentes: number }>();
    const acha = (categoria: string) => {
      const chave = normalizarCategoria(categoria);
      let l = porChave.get(chave);
      if (!l) porChave.set(chave, (l = { chave, grafias: [], titulos: 0, valor: 0, aberto: 0, recorrentes: 0 }));
      const g = String(categoria ?? '').trim();
      if (g && !l.grafias.includes(g)) l.grafias.push(g);
      return l;
    };
    for (const t of titulos) {
      const l = acha(t.categoria);
      l.titulos += t._count;
      l.valor += n(t._sum.valor);
      l.aberto += n(t._sum.valor) - n(t._sum.pago);
    }
    for (const r of recorrentes) acha(r.categoria).recorrentes += r._count;

    const categorias = [...porChave.values()]
      .map((l) => {
        const r = resolverCategoria(l.chave, mapa, lancavel);
        return {
          chave: l.chave,
          rotulo: l.grafias[0] || '(sem categoria)',
          grafias: l.grafias,
          titulos: l.titulos,
          recorrentes: l.recorrentes,
          valor: r2(l.valor),
          aberto: r2(Math.max(0, l.aberto)),
          contaCodigo: r.situacao === 'sem_vinculo' ? null : r.conta,
          contaNome: r.situacao === 'sem_vinculo' ? null : nomeConta.get(r.conta) ?? null,
          situacao: r.situacao,
          dependeDe: r.dependeDe,
        };
      })
      .sort((a, b) => b.valor - a.valor);

    const conta = (situacao: string) => categorias.filter((c) => c.situacao === situacao);
    return {
      contas: contas.map((c) => ({
        id: c.id,
        codigo: c.codigo,
        nome: c.nome,
        classe: c.classe,
        natureza: c.natureza,
        sintetica: c.sintetica,
        naoClassificado: c.naoClassificado,
        formula: c.formula,
        observacao: c.observacao,
        ativa: c.ativa,
        origem: c.origem,
        nivel: c.codigo.split('.').length,
        categorias: categorias.filter((k) => k.contaCodigo === c.codigo).map((k) => k.rotulo),
      })),
      categorias,
      resumo: {
        contas: contas.length,
        lancaveis: contas.filter((c) => !c.sintetica && c.ativa).length,
        categorias: categorias.length,
        confirmadas: conta('confirmada').length,
        sugeridas: conta('sugerida').length,
        semVinculo: conta('sem_vinculo').length,
        valorSemVinculo: r2(conta('sem_vinculo').reduce((s, c) => s + c.valor, 0)),
        valorSugerido: r2(conta('sugerida').reduce((s, c) => s + c.valor, 0)),
      },
    };
  }

  async criarConta(empresaId: number, dto: { codigo: string; nome: string; sintetica?: boolean; observacao?: string }, usuario: string) {
    await this.garantirPadrao(empresaId);
    const existentes = await this.prisma.planoConta.findMany({ where: { empresaId } });
    const v = validarNovaConta(dto, existentes);
    if (v.erros.length) throw new BadRequestException(v.erros.join(' '));
    return this.prisma.planoConta.create({
      data: {
        empresaId,
        codigo: dto.codigo.trim(),
        nome: dto.nome.trim(),
        classe: v.classe!,
        natureza: v.natureza!,
        sintetica: !!dto.sintetica,
        observacao: dto.observacao?.trim() || null,
        origem: 'manual',
        criadoPor: usuario,
        atualizadoPor: usuario,
      },
    });
  }

  async editarConta(empresaId: number, id: number, dto: { nome?: string; observacao?: string | null; ativa?: boolean }, usuario: string) {
    const conta = await this.prisma.planoConta.findFirst({ where: { id, empresaId } });
    if (!conta) throw new NotFoundException('Conta não encontrada.');
    if (dto.nome !== undefined && dto.nome.trim().length < 3) throw new BadRequestException('Dê um nome à conta (mínimo 3 letras).');
    if (dto.ativa === false) {
      if (conta.codigo === CONTA_SEM_VINCULO) {
        throw new ConflictException('Esta é a conta para onde vai tudo que ainda não foi classificado — não pode ser desativada.');
      }
      const filhas = await this.prisma.planoConta.count({ where: { empresaId, ativa: true, codigo: { startsWith: conta.codigo + '.' } } });
      if (filhas) throw new ConflictException(`A conta ${conta.codigo} tem ${filhas} conta(s) ativa(s) abaixo dela. Desative-as primeiro.`);
      const usos = await this.prisma.planoContaCategoria.count({ where: { empresaId, contaCodigo: conta.codigo } });
      if (usos) throw new ConflictException(`Há ${usos} categoria(s) vinculada(s) à conta ${conta.codigo}. Mude o vínculo delas antes de desativar.`);
    }
    return this.prisma.planoConta.update({
      where: { id },
      data: {
        nome: dto.nome !== undefined ? dto.nome.trim() : undefined,
        observacao: dto.observacao !== undefined ? dto.observacao?.trim() || null : undefined,
        ativa: dto.ativa,
        atualizadoPor: usuario,
      },
    });
  }

  /** Só apaga conta criada na tela, sem filhas e sem categoria vinculada. As do padrão são desativadas, nunca apagadas. */
  async excluirConta(empresaId: number, id: number) {
    const conta = await this.prisma.planoConta.findFirst({ where: { id, empresaId } });
    if (!conta) throw new NotFoundException('Conta não encontrada.');
    if (conta.origem !== 'manual') throw new ConflictException('Conta do plano padrão não é excluída — desative-a se não for usar.');
    const filhas = await this.prisma.planoConta.count({ where: { empresaId, codigo: { startsWith: conta.codigo + '.' } } });
    if (filhas) throw new ConflictException(`A conta ${conta.codigo} tem contas abaixo dela.`);
    const usos = await this.prisma.planoContaCategoria.count({ where: { empresaId, contaCodigo: conta.codigo } });
    if (usos) throw new ConflictException(`Há ${usos} categoria(s) vinculada(s) a esta conta.`);
    await this.prisma.planoConta.delete({ where: { id } });
    return { ok: true };
  }

  /** Liga uma categoria a uma conta. Quem escolhe na tela está CONFIRMANDO. */
  async vincular(empresaId: number, dto: { categoria: string; contaCodigo: string }, usuario: string) {
    const chave = normalizarCategoria(dto.categoria);
    if (!chave) throw new BadRequestException('Informe a categoria.');
    const conta = await this.prisma.planoConta.findFirst({ where: { empresaId, codigo: dto.contaCodigo } });
    if (!conta) throw new NotFoundException(`A conta ${dto.contaCodigo} não existe.`);
    if (conta.sintetica) throw new BadRequestException(`A conta ${conta.codigo} (${conta.nome}) só soma as contas abaixo dela. Escolha uma conta que recebe lançamento.`);
    if (!conta.ativa) throw new BadRequestException(`A conta ${conta.codigo} está inativa.`);
    const rotulo = String(dto.categoria).trim().slice(0, 120);
    // Escolha feita por uma pessoa encerra a espera: o "depende de" sai, a não ser
    // que ela tenha escolhido outra conta "…99" (aí continua pendente de verdade).
    const anterior = await this.prisma.planoContaCategoria.findUnique({ where: { empresaId_chave: { empresaId, chave } } });
    const dependeDe = conta.naoClassificado && anterior?.contaCodigo === conta.codigo ? anterior.dependeDe : null;
    return this.prisma.planoContaCategoria.upsert({
      where: { empresaId_chave: { empresaId, chave } },
      create: { empresaId, chave, rotulo, contaCodigo: conta.codigo, situacao: 'confirmada', dependeDe, atualizadoPor: usuario },
      update: { contaCodigo: conta.codigo, situacao: 'confirmada', dependeDe, atualizadoPor: usuario },
    });
  }

  /** Aceita as sugestões como estão (as escolhidas, ou todas). */
  async confirmar(empresaId: number, chaves: string[] | undefined, usuario: string) {
    const r = await this.prisma.planoContaCategoria.updateMany({
      where: { empresaId, situacao: 'sugerida', ...(chaves?.length ? { chave: { in: chaves.map(normalizarCategoria) } } : {}) },
      data: { situacao: 'confirmada', atualizadoPor: usuario },
    });
    return { confirmadas: r.count };
  }

  async desvincular(empresaId: number, categoria: string) {
    const chave = normalizarCategoria(categoria);
    await this.prisma.planoContaCategoria.deleteMany({ where: { empresaId, chave } });
    return { ok: true };
  }

  /**
   * LEITURA POR CONTA (DRE gerencial) de um período.
   *
   *   competência  receita = nota autorizada pela data de emissão
   *                despesa = título a pagar pelo VENCIMENTO (pago ou não)
   *   caixa        receita = o que foi recebido, pela data da baixa
   *                despesa = o que foi pago, pela data da baixa
   *
   * Não fecha lucro: devolve junto tudo o que impede a leitura de ser definitiva.
   */
  async leitura(empresaId: number, f: FiltroLeitura) {
    const base: BaseLeitura = f.base === 'caixa' ? 'caixa' : 'competencia';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.de) || !/^\d{4}-\d{2}-\d{2}$/.test(f.ate)) throw new BadRequestException('Informe o período (de / até).');
    const de = new Date(`${f.de}T00:00:00.000-03:00`);
    const ate = new Date(`${f.ate}T23:59:59.999-03:00`);
    if (!(de.getTime() <= ate.getTime())) throw new BadRequestException('A data inicial é depois da final.');
    if ((ate.getTime() - de.getTime()) / 86400000 > 800) throw new BadRequestException('Período muito longo (máximo de 2 anos).');
    const filial = f.filialId ? { filialId: f.filialId } : {};
    const periodo = { gte: de, lte: ate };

    const { contas, mapa, lancavel } = await this.carregar(empresaId);

    const [pagar, notas, receber] = await Promise.all([
      this.prisma.contaPagar.findMany({
        where: { empresaId, ...filial, ...(base === 'caixa' ? { pagoEm: periodo, pago: { gt: 0 } } : { vencimento: periodo }) },
        select: { categoria: true, valor: true, pago: true, juros: true, filialId: true },
      }),
      base === 'competencia'
        ? this.prisma.notaFiscal.findMany({
            where: { empresaId, ...filial, status: 'autorizada', emitidaEm: periodo, tipo: { in: [...Object.keys(TIPO_NF_CONTA), 'complemento_icms'] } },
            select: { tipo: true, valor: true, valorProdutos: true, valorIcms: true, valorPis: true, valorCofins: true, valorIpi: true },
          })
        : Promise.resolve([]),
      base === 'caixa'
        ? this.prisma.contaReceber.findMany({ where: { empresaId, ...filial, pagoEm: periodo, pago: { gt: 0 } }, select: { pago: true, juros: true } })
        : Promise.resolve([]),
    ]);

    const lancamentos: Lancamento[] = [];
    // Para o detalhe: o que compõe cada conta.
    const origem = new Map<string, Map<string, { rotulo: string; qtd: number; valor: number; situacao: string }>>();
    const lanca = (conta: string, valor: number, rotulo: string, situacao = 'confirmada') => {
      if (!valor) return;
      lancamentos.push({ conta, valor });
      let m = origem.get(conta);
      if (!m) origem.set(conta, (m = new Map()));
      const o = m.get(rotulo) || { rotulo, qtd: 0, valor: 0, situacao };
      o.qtd += 1;
      o.valor += valor;
      m.set(rotulo, o);
    };

    // ------------------------------------------------------------- a pagar
    const pend = new Map<string, { categoria: string; situacao: string; conta: string; dependeDe: string | null; titulos: number; valor: number }>();
    let semFilial = { titulos: 0, valor: 0 };
    for (const t of pagar) {
      const valor = base === 'caixa' ? n(t.pago) : n(t.valor);
      const r = resolverCategoria(t.categoria, mapa, lancavel);
      const rotulo = String(t.categoria || '').trim() || '(sem categoria)';
      lanca(r.conta, valor, rotulo, r.situacao);
      if (n(t.juros) > 0) lanca(CONTA_JUROS_PAGOS, n(t.juros), 'Juros/multa pagos em títulos', 'confirmada');
      if (t.filialId == null) semFilial = { titulos: semFilial.titulos + 1, valor: semFilial.valor + valor };
      if (r.situacao !== 'confirmada' || r.dependeDe) {
        const k = normalizarCategoria(t.categoria) || '(sem categoria)';
        const p = pend.get(k) || { categoria: rotulo, situacao: r.situacao, conta: r.conta, dependeDe: r.dependeDe, titulos: 0, valor: 0 };
        p.titulos += 1;
        p.valor += valor;
        pend.set(k, p);
      }
    }

    // ------------------------------------------------------------- receita
    const notasSemTotais = { notas: 0, valor: 0 };
    const complementos = { notas: 0, valor: 0 };
    for (const nf of notas) {
      if (nf.tipo === 'complemento_icms') {
        complementos.notas += 1;
        complementos.valor += n(nf.valor);
        continue;
      }
      const conta = TIPO_NF_CONTA[nf.tipo];
      lanca(conta, n(nf.valor), nf.tipo === 'venda' ? 'Notas de venda' : nf.tipo === 'faturamento' ? 'Notas de venda p/ entrega futura' : 'Notas de devolução de venda');
      if (nf.tipo === 'devolucao_venda') continue;
      if (nf.valorProdutos == null) {
        notasSemTotais.notas += 1;
        notasSemTotais.valor += n(nf.valor);
        continue;
      }
      lanca('4.1.01', n(nf.valorIcms), 'ICMS destacado nas notas');
      lanca('4.1.02', n(nf.valorPis), 'PIS destacado nas notas');
      lanca('4.1.03', n(nf.valorCofins), 'COFINS destacado nas notas');
      lanca('4.1.04', n(nf.valorIpi), 'IPI destacado nas notas');
    }
    for (const t of receber) {
      lanca('3.1.01', n(t.pago), 'Recebimentos de clientes');
      if (n(t.juros) > 0) lanca(CONTA_JUROS_RECEBIDOS, n(t.juros), 'Juros/multa recebidos');
    }

    const linhas = somarNaArvore(contas, lancamentos);
    const dre = resumirDre(linhas);
    const pendencias = [...pend.values()].map((p) => ({ ...p, valor: r2(p.valor) })).sort((a, b) => b.valor - a.valor);
    const soma = (situacoes: string[], comEspera = false) =>
      r2(pendencias.filter((p) => situacoes.includes(p.situacao) || (comEspera && !!p.dependeDe)).reduce((s, p) => s + p.valor, 0));

    // Só as contas com valor — e os grupos delas — para a tela não virar lista de zeros.
    const comValor = new Set<string>();
    for (const l of linhas) {
      if (!l.valor) continue;
      for (let c: string | null = l.codigo; c; c = paiDe(c)) comValor.add(c);
    }
    const semVinculo = soma(['sem_vinculo']);
    const sugerido = soma(['sugerida']);
    const emEspera = r2(pendencias.filter((p) => p.dependeDe).reduce((s, p) => s + p.valor, 0));
    const naoClassificado = r2(linhas.filter((l) => l.naoClassificado && !l.sintetica).reduce((s, l) => s + l.valor, 0));

    const avisos: string[] = [];
    if (naoClassificado > 0) avisos.push(`${brl(naoClassificado)} estão em contas de "não classificado" (…99): falta vincular a categoria ou decidir o critério.`);
    if (sugerido > 0) avisos.push(`${brl(sugerido)} usam vínculo SUGERIDO (plano do CFO), ainda não confirmado pelo financeiro.`);
    if (notasSemTotais.notas) avisos.push(`${notasSemTotais.notas} nota(s) de venda (${brl(notasSemTotais.valor)}) não têm os totais de imposto lidos do XML: a dedução delas NÃO foi apurada.`);
    if (!f.filialId && semFilial.titulos) avisos.push(`${semFilial.titulos} título(s) a pagar do período (${brl(semFilial.valor)}) não têm empresa (CNPJ) definida: entram em "todas", mas não em nenhuma empresa.`);
    if (base === 'competencia') {
      avisos.push('Despesa pelo VENCIMENTO do título, não pelo mês a que ela se refere — é uma aproximação da competência.');
      avisos.push('Imposto: o grupo 4 vem do que está destacado nas notas; guias pagas (categoria IMPOSTOS) aparecem à parte e podem ser o mesmo imposto.');
    } else {
      avisos.push('Base caixa: receita = títulos recebidos no período; não separa venda de entrega futura nem deduz imposto destacado em nota.');
    }
    avisos.push('Estoque não é considerado: compra de material entra inteira no custo do período em que vence/é paga.');

    return {
      periodo: { de: f.de, ate: f.ate },
      base,
      filialId: f.filialId ?? null,
      linhas: linhas
        .filter((l) => comValor.has(l.codigo))
        .map((l) => ({
          ...l,
          origens: l.sintetica ? [] : [...(origem.get(l.codigo)?.values() || [])].map((o) => ({ ...o, valor: r2(o.valor) })).sort((a, b) => b.valor - a.valor),
        })),
      dre,
      parcial: naoClassificado > 0 || sugerido > 0 || notasSemTotais.notas > 0,
      pendencias: {
        naoClassificado,
        semVinculo,
        sugerido,
        emEspera,
        categorias: pendencias,
        notasSemTotais: { notas: notasSemTotais.notas, valor: r2(notasSemTotais.valor) },
        complementos: { notas: complementos.notas, valor: r2(complementos.valor) },
        semFilial: { titulos: semFilial.titulos, valor: r2(semFilial.valor) },
      },
      avisos,
      totais: { titulosPagar: pagar.length, notas: notas.length, recebimentos: receber.length },
    };
  }
}
