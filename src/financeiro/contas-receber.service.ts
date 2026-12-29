import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ContaReceber, Prisma, TituloStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateContaReceberDto } from './dto/create-conta-receber.dto';
import { UpdateContaReceberDto } from './dto/update-conta-receber.dto';
import { calcularStatusTitulo } from './titulo-status.util';
import { dataDaBaixa } from './baixa.util';

type FilialResumo = { id: number; nome: string; cnpj: string | null };
/** Título a receber com status recalculado e saldo em aberto. */
export type ContaReceberView = ContaReceber & { status: TituloStatus; saldo: string; filial?: FilialResumo | null; nfNumero?: string | null };

/**
 * Regra de comissão automática: ao QUITAR um título, gera comissão "a receber"
 * (registro em Comissões, status "A pagar") para cada participante, calculada
 * sobre o LÍQUIDO (valor − imposto da empresa emissora).
 *
 * Vale para TODOS os clientes, independente do representante da conta, e para
 * todo título — com ou sem pedido (regra do Herberth, 29/12/2026). O
 * representante, quando existe, ganha a comissão dele À PARTE.
 * Para mudar os participantes ou o percentual, edite esta constante.
 */
const REGRA_COMISSAO_VENDA: Array<{ vendedor: string; percentual: number }> = [
  { vendedor: 'HERBERTH', percentual: 0.025 },
  // MARCELLO GAMERO saiu do grupo em 12/2026: não gera mais comissão nas vendas novas.
];

@Injectable()
export class ContasReceberService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Empresa emissora de um título: a dele; senão a da NF; senão a do pedido.
   * Títulos antigos nasceram sem `filialId` — sem este fallback o imposto saía
   * 0% e a comissão era calculada sobre o bruto.
   */
  private async impostoDoTitulo(t: { filialId: number | null; notaFiscalId: number | null; pedidoId: number | null }): Promise<number> {
    let filialId = t.filialId;
    if (!filialId && t.notaFiscalId) {
      filialId = (await this.prisma.notaFiscal.findUnique({ where: { id: t.notaFiscalId }, select: { filialId: true } }))?.filialId ?? null;
    }
    if (!filialId && t.pedidoId) {
      filialId = (await this.prisma.pedido.findUnique({ where: { id: t.pedidoId }, select: { filialId: true } }))?.filialId ?? null;
    }
    if (!filialId) return 0;
    const f = await this.prisma.filial.findUnique({ where: { id: filialId }, select: { impostoVendaPercent: true } });
    return Number(f?.impostoVendaPercent ?? 0);
  }

  /**
   * Gera as comissões quando o título a receber é totalmente quitado.
   * Idempotente (flag comissaoGerada). Todo título comissiona — com pedido ou
   * sem (aí a comissão aponta só para o título); o líquido usa o imposto (%) da
   * empresa emissora.
   */
  private async gerarComissoesVenda(tituloId: number, empresaId: number): Promise<void> {
    const t = await this.prisma.contaReceber.findUnique({ where: { id: tituloId } });
    if (!t || t.comissaoGerada) return;
    if (t.valor.minus(t.pago).greaterThan(0.005)) return; // ainda não quitado
    const impostoPct = await this.impostoDoTitulo(t);
    const bruto = Number(t.valor);
    const liquido = Number((bruto * (1 - impostoPct / 100)).toFixed(2));
    // Comissão do REPRESENTANTE da conta: a do pedido; sem pedido, a do cadastro do cliente.
    const ped = t.pedidoId
      ? await this.prisma.pedido.findUnique({
          where: { id: t.pedidoId },
          select: { comissaoRepresentante: true, comissaoPercent: true, comissaoComImposto: true },
        })
      : null;
    const cli = await this.prisma.cliente.findUnique({
      where: { id: t.clienteId },
      select: { nome: true, representante: true, comissaoPercent: true, comissaoComImposto: true },
    });
    let repNome = ((ped ? ped.comissaoRepresentante : cli?.representante) ?? '').trim();
    let repPct = Number((ped ? ped.comissaoPercent : cli?.comissaoPercent) ?? 0); // ex.: 5 => 5%
    let repComImposto = !!(ped ? ped.comissaoComImposto : cli?.comissaoComImposto);
    // ===== Regra fixa INTS: SEMPRE 10% do faturamento SEM abater imposto (bruto),
    // para o "REPRESENTANTE OFICIAL" (sobrepõe o que estiver no pedido). =====
    if (/INSTITUTO NACIONAL DE TECNOLOGIA/i.test(cli?.nome ?? '')) {
      repNome = (cli?.representante || '').trim() || 'REPRESENTANTE OFICIAL';
      repPct = 10;
      repComImposto = true;
    }
    // Base do representante: "com imposto" = valor cheio (bruto); senão = líquido.
    const baseRep = repComImposto ? bruto : liquido;
    await this.prisma.$transaction(async (tx) => {
      for (const r of REGRA_COMISSAO_VENDA) {
        const comissao = Number((liquido * r.percentual).toFixed(2));
        await tx.comissao.create({
          data: {
            empresaId,
            pedidoId: t.pedidoId,
            contaReceberId: t.id,
            vendedor: r.vendedor,
            valorVenda: new Prisma.Decimal(liquido),
            percentual: new Prisma.Decimal(r.percentual),
            comissao: new Prisma.Decimal(comissao),
            statusPgto: 'A pagar',
            baseImposto: 'liquido',
          },
        });
      }
      // Gera a comissão do representante, se houver representante + % no pedido.
      if (repNome && repPct > 0) {
        const frac = repPct / 100;
        const comissaoRep = Number((baseRep * frac).toFixed(2));
        await tx.comissao.create({
          data: {
            empresaId,
            pedidoId: t.pedidoId,
            contaReceberId: t.id,
            vendedor: repNome,
            valorVenda: new Prisma.Decimal(baseRep),
            percentual: new Prisma.Decimal(frac),
            comissao: new Prisma.Decimal(comissaoRep),
            statusPgto: 'A pagar',
            baseImposto: repComImposto ? 'bruto' : 'liquido',
          },
        });
      }
      await tx.contaReceber.update({ where: { id: tituloId }, data: { comissaoGerada: true } });
    }, { maxWait: 15_000, timeout: 30_000 });
  }

  async findAll(empresaId: number, status?: TituloStatus): Promise<ContaReceberView[]> {
    const titulos = await this.prisma.contaReceber.findMany({
      where: { empresaId },
      include: { filial: { select: { id: true, nome: true, cnpj: true } } },
      orderBy: { vencimento: 'asc' },
    });
    // Número da NF de origem (p/ o financeiro saber a que NF cada título se refere).
    const nfIds = [...new Set(titulos.map((t) => t.notaFiscalId).filter((x): x is number => x != null))];
    const nfs = nfIds.length
      ? await this.prisma.notaFiscal.findMany({ where: { id: { in: nfIds } }, select: { id: true, numero: true } })
      : [];
    const nfMap = new Map(nfs.map((n) => [n.id, n.numero]));
    return titulos
      .map((t) => ({
        ...this.comStatus(t),
        nfNumero: (t.notaFiscalId ? nfMap.get(t.notaFiscalId) : null) ?? t.documento ?? null,
      }))
      .filter((t) => !status || t.status === status);
  }

  async create(dto: CreateContaReceberDto, empresaId: number): Promise<ContaReceberView> {
    const cliente = await this.prisma.cliente.findUnique({ where: { id: dto.clienteId } });
    if (!cliente || cliente.empresaId !== empresaId) {
      throw new NotFoundException(`Cliente ${dto.clienteId} não encontrado.`);
    }
    let filialDoPedido: number | null = null;
    if (dto.pedidoId) {
      const pedido = await this.prisma.pedido.findUnique({ where: { id: dto.pedidoId } });
      if (!pedido || pedido.empresaId !== empresaId) {
        throw new NotFoundException(`Pedido ${dto.pedidoId} não encontrado.`);
      }
      filialDoPedido = pedido.filialId;
    }
    // Sem empresa informada, o título herda a do pedido (base do imposto na comissão).
    let filialId = dto.filialId ?? filialDoPedido ?? undefined;
    if (filialId) {
      const fil = await this.prisma.filial.findUnique({ where: { id: filialId } });
      if (!fil || fil.empresaId !== empresaId) throw new NotFoundException(`Filial ${filialId} não encontrada.`);
    }
    const vencimento = new Date(dto.vencimento);
    const valor = new Prisma.Decimal(dto.valor);
    const titulo = await this.prisma.contaReceber.create({
      data: {
        empresaId,
        filialId,
        documento: dto.documento,
        obs: dto.obs?.trim() || null,
        clienteId: dto.clienteId,
        pedidoId: dto.pedidoId,
        vencimento,
        valor,
        pago: 0,
        status: calcularStatusTitulo(valor, new Prisma.Decimal(0), vencimento),
      },
      include: { filial: { select: { id: true, nome: true, cnpj: true } } },
    });
    return this.comStatus(titulo);
  }

  /**
   * Baixa (recebe) o título — parcial ou total.
   *
   * `excedenteComoJuros`: quem dá baixa tem em mãos o valor TOTAL recebido, não a
   * divisão entre principal e juros. Com o flag, o que passar do saldo vira juros
   * automaticamente — a mesma conta que a mensagem de erro mandava fazer na mão.
   */
  async baixar(id: number, empresaId: number, valorBaixa?: number, juros?: number, excedenteComoJuros = false, pagoEm?: string | Date): Promise<ContaReceberView> {
    const titulo = await this.prisma.contaReceber.findUnique({ where: { id } });
    if (!titulo || titulo.empresaId !== empresaId) {
      throw new NotFoundException(`Título a receber ${id} não encontrado.`);
    }
    const restante = titulo.valor.minus(titulo.pago);
    if (restante.lessThanOrEqualTo(0)) {
      throw new ConflictException('Título já está quitado.');
    }
    let baixa = valorBaixa != null ? new Prisma.Decimal(valorBaixa) : restante;
    let jurosDec = juros != null && juros > 0 ? new Prisma.Decimal(juros) : new Prisma.Decimal(0);
    // O valor da baixa é o PRINCIPAL. O que o cliente pagou a mais por atraso é
    // juros — se entrasse no principal, o título ficaria com "pago" maior que o
    // valor e o ganho do atraso sumiria dentro da venda.
    if (baixa.greaterThan(restante)) {
      const excedente = baixa.minus(restante);
      if (!excedenteComoJuros) {
        throw new BadRequestException(
          `Valor da baixa (${baixa.toFixed(2)}) excede o saldo (${restante.toFixed(2)}) em ${excedente.toFixed(2)}. `
          + 'O valor da baixa é só o PRINCIPAL — a diferença de atraso vai no campo Juros/multa.',
        );
      }
      jurosDec = jurosDec.plus(excedente);
      baixa = restante;
    }
    const novoPago = titulo.pago.plus(baixa);
    const atualizado = await this.prisma.contaReceber.update({
      where: { id },
      data: {
        pago: novoPago,
        juros: titulo.juros.plus(jurosDec),
        // Dia em que o dinheiro ENTROU — é por ele que o extrato casa com o
        // título na conciliação, não pelo dia em que a baixa foi digitada.
        pagoEm: dataDaBaixa(pagoEm),
        status: calcularStatusTitulo(titulo.valor, novoPago, titulo.vencimento),
      },
    });
    // Regra de comissão automática ao quitar (não bloqueia a baixa se falhar).
    if (novoPago.greaterThanOrEqualTo(titulo.valor)) {
      try { await this.gerarComissoesVenda(id, empresaId); } catch { /* segue a baixa */ }
    }
    return this.comStatus(atualizado);
  }

  async editar(id: number, dto: UpdateContaReceberDto, empresaId: number): Promise<ContaReceberView> {
    const t = await this.prisma.contaReceber.findUnique({ where: { id } });
    if (!t || t.empresaId !== empresaId) {
      throw new NotFoundException(`Título a receber ${id} não encontrado.`);
    }
    const vencimento = dto.vencimento ? new Date(dto.vencimento) : t.vencimento;
    const valor = dto.valor != null ? new Prisma.Decimal(dto.valor) : t.valor;
    if (valor.lessThan(t.pago)) {
      throw new BadRequestException(`O valor não pode ser menor que o já recebido (${t.pago.toFixed(2)}).`);
    }
    const atualizado = await this.prisma.contaReceber.update({
      where: { id },
      data: {
        vencimento,
        valor,
        status: calcularStatusTitulo(valor, t.pago, vencimento),
        // undefined = não mexe; '' = apaga a observação.
        ...(dto.obs !== undefined ? { obs: dto.obs.trim() || null } : {}),
        ...(dto.antecipadoEm !== undefined
          ? dto.antecipadoEm === null
            ? { antecipadoEm: null, antecipacao: null, antecipacaoJuros: null }
            : { antecipadoEm: new Date(dto.antecipadoEm) }
          : {}),
        ...(dto.antecipacao !== undefined ? { antecipacao: dto.antecipacao.trim() || null } : {}),
        ...(dto.antecipacaoJuros !== undefined ? { antecipacaoJuros: new Prisma.Decimal(dto.antecipacaoJuros) } : {}),
      },
    });
    return this.comStatus(atualizado);
  }

  /**
   * PARCELAMENTO de um título a receber: um título de R$ 4.290 vira 3 de
   * R$ 1.430, cada um com seu vencimento.
   *
   * O título original VIRA a parcela 1 (não é apagado): assim o pedido, a NF e
   * a comissão continuam penduradas nele, e o cancelamento da NF segue
   * derrubando tudo em cascata. As outras parcelas nascem como cópias dele.
   *
   * Recusa quando já houve recebimento (parcelar o que foi pago em parte muda o
   * que o cliente deve) e quando existe boleto vivo — o banco já registrou
   * aquele valor e aquele vencimento; dividir aqui faria o boleto cobrar uma
   * coisa e o sistema outra.
   */
  async parcelar(
    id: number,
    empresaId: number,
    parcelas: Array<{ vencimento: string; valor: number }>,
  ): Promise<{ parcelas: ContaReceberView[]; total: string }> {
    const t = await this.prisma.contaReceber.findUnique({ where: { id } });
    if (!t || t.empresaId !== empresaId) {
      throw new NotFoundException(`Título a receber ${id} não encontrado.`);
    }
    const n = (parcelas ?? []).length;
    if (n < 2) throw new BadRequestException('Informe ao menos 2 parcelas.');
    if (n > 36) throw new BadRequestException('No máximo 36 parcelas.');
    if (t.pago.greaterThan(0)) {
      throw new BadRequestException(
        `Este título já tem R$ ${t.pago.toFixed(2)} recebido — não dá para parcelar. `
        + 'Receba o saldo ou estorne o recebimento antes.',
      );
    }
    // Boleto vivo = o banco já tem esse título registrado com valor e vencimento.
    const vivos = await this.prisma.boleto.findMany({
      where: { contaReceberId: id, status: { notIn: ['baixado', 'rejeitado'] } },
      select: { nossoNumero: true, status: true },
    });
    if (vivos.length) {
      throw new BadRequestException(
        `Este título já tem boleto (${vivos.map((b) => `${b.nossoNumero} · ${b.status}`).join(', ')}). `
        + 'Peça a baixa do boleto no banco antes de parcelar, senão a cobrança sai diferente do sistema.',
      );
    }

    const valores = parcelas.map((p) => new Prisma.Decimal(Number(p.valor).toFixed(2)));
    if (valores.some((v) => v.lessThanOrEqualTo(0))) {
      throw new BadRequestException('Toda parcela precisa ter valor maior que zero.');
    }
    const total = valores.reduce((s, v) => s.plus(v), new Prisma.Decimal(0));

    // "2635" já parcelado antes não vira "2635 (1/3) (1/2)".
    const baseDoc = (t.documento ?? '').replace(/\s*\(\d+\/\d+\)\s*$/, '').trim();
    const doc = (i: number) => `${baseDoc} (${i + 1}/${n})`.trim().slice(0, 60);
    const linha = (i: number) => {
      const venc = new Date(parcelas[i].vencimento);
      return {
        empresaId: t.empresaId,
        filialId: t.filialId,
        pedidoId: t.pedidoId,
        notaFiscalId: t.notaFiscalId,
        clienteId: t.clienteId,
        documento: doc(i),
        vencimento: venc,
        valor: valores[i],
        formaCobranca: t.formaCobranca,
        status: calcularStatusTitulo(valores[i], new Prisma.Decimal(0), venc),
      };
    };

    // Duas escritas, não uma por parcela: o Neon derruba transação longa.
    const atualizado = await this.prisma.contaReceber.update({ where: { id }, data: linha(0) });
    const novas = Array.from({ length: n - 1 }, (_, k) => linha(k + 1));
    await this.prisma.contaReceber.createMany({ data: novas });

    const criadas = await this.prisma.contaReceber.findMany({
      where: { empresaId, clienteId: t.clienteId, documento: { in: novas.map((x) => x.documento) }, id: { not: id } },
      orderBy: { vencimento: 'asc' },
    });
    return {
      parcelas: [this.comStatus(atualizado), ...criadas.map((c) => this.comStatus(c))],
      total: total.toFixed(2),
    };
  }

  async excluir(id: number, empresaId: number): Promise<{ removido: true; id: number }> {
    const t = await this.prisma.contaReceber.findUnique({ where: { id } });
    if (!t || t.empresaId !== empresaId) {
      throw new NotFoundException(`Título a receber ${id} não encontrado.`);
    }
    await this.prisma.contaReceber.delete({ where: { id } });
    return { removido: true, id };
  }

  /** Exclusão em lote (só títulos da empresa). */
  async excluirLote(ids: number[], empresaId: number): Promise<{ removidos: number }> {
    const list = (ids || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
    if (!list.length) return { removidos: 0 };
    const r = await this.prisma.contaReceber.deleteMany({ where: { id: { in: list }, empresaId } });
    return { removidos: r.count };
  }

  /** Baixa (recebimento total) em lote dos títulos selecionados. */
  async baixarLote(ids: number[], empresaId: number, pagoEm?: string): Promise<{ baixados: number }> {
    const list = (ids || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
    if (!list.length) return { baixados: 0 };
    const titulos = await this.prisma.contaReceber.findMany({ where: { id: { in: list }, empresaId } });
    const quando = dataDaBaixa(pagoEm);
    let baixados = 0;
    for (const t of titulos) {
      if (t.valor.minus(t.pago).lessThanOrEqualTo(0)) continue;
      await this.prisma.contaReceber.update({
        where: { id: t.id },
        data: { pago: t.valor, pagoEm: quando, status: calcularStatusTitulo(t.valor, t.valor, t.vencimento) },
      });
      try { await this.gerarComissoesVenda(t.id, empresaId); } catch { /* segue */ }
      baixados++;
    }
    return { baixados };
  }

  private comStatus(t: ContaReceber): ContaReceberView {
    return {
      ...t,
      status: calcularStatusTitulo(t.valor, t.pago, t.vencimento),
      saldo: t.valor.minus(t.pago).toFixed(2),
    };
  }
}
