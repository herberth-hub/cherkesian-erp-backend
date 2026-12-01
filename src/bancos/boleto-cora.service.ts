import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';
import { get } from 'https';
import { PrismaService } from '../prisma/prisma.service';
import { ContasReceberService } from '../financeiro/contas-receber.service';
import { ExtratoService } from './extrato/extrato.service';
import { CoraCobranca } from './extrato/fontes/cora.fonte';

const dig = (s: unknown) => String(s ?? '').replace(/\D/g, '');

/** Status do boleto no Cora que significam dinheiro recebido. */
const PAGOS = new Set(['PAID']);
/** Status que significam que o boleto não vale mais (sem pagamento). */
const CANCELADOS = new Set(['CANCELLED', 'CANCELED']);

export type DecisaoCora =
  | { acao: 'baixar'; recebido: number; baixa: number; juros: number; em: Date }
  | { acao: 'ja_quitado'; recebido: number; em: Date }
  | { acao: 'cancelado' }
  | { acao: 'aguardar' };

/**
 * O que fazer com o título diante do boleto como o Cora devolve.
 *
 * Mesma regra do retorno CNAB: o que o cliente pagou até o saldo é PRINCIPAL;
 * o que passou disso (multa/juros de atraso) entra como juros. A data da baixa
 * é a do pagamento no banco, não a da consulta.
 */
export function decidirCora(inv: CoraCobranca, saldoTitulo: number, agora: Date = new Date()): DecisaoCora {
  const st = String(inv.status || '').toUpperCase();
  if (CANCELADOS.has(st)) return { acao: 'cancelado' };
  if (!PAGOS.has(st)) return { acao: 'aguardar' };
  const pagos = (inv.payments ?? []).reduce((s, p) => s + Number(p.total_paid ?? 0), 0);
  const centavos = Number(inv.total_paid ?? 0) || pagos || Number(inv.total_amount ?? 0);
  const recebido = Math.round(centavos) / 100;
  const quando = [...(inv.payments ?? [])].map((p) => p.finalized_at).filter(Boolean).pop() || inv.occurrence_date || null;
  const em = quando ? new Date(quando) : agora;
  const emValida = isNaN(em.getTime()) ? agora : em;
  if (saldoTitulo <= 0) return { acao: 'ja_quitado', recebido, em: emValida };
  const baixa = Math.min(recebido, saldoTitulo);
  const juros = Math.max(0, recebido - saldoTitulo);
  return { acao: 'baixar', recebido, baixa: Number(baixa.toFixed(2)), juros: Number(juros.toFixed(2)), em: emValida };
}

/** Baixa um arquivo público (o PDF do boleto que o Cora hospeda). */
export function baixarUrl(url: string, saltos = 0): Promise<Buffer> {
  return new Promise((ok, falha) => {
    get(url, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && saltos < 5) {
        res.resume();
        ok(baixarUrl(new URL(res.headers.location, url).toString(), saltos + 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); falha(new Error(`PDF do boleto indisponível (HTTP ${res.statusCode}).`)); return; }
      const partes: Buffer[] = [];
      res.on('data', (c: Buffer) => partes.push(c));
      res.on('end', () => ok(Buffer.concat(partes)));
    }).on('error', falha);
  });
}

/**
 * BOLETO PELO CORA (API), com BAIXA AUTOMÁTICA.
 *
 * O Cora não tem remessa nem retorno: o boleto é emitido na hora pela API e o
 * pagamento se descobre consultando o boleto. Então o ERP guarda o id do Cora
 * (`externoId`) e, de tempos em tempos, pergunta a situação de cada boleto em
 * aberto. Pago → baixa no título pela mesma regra da baixa manual (inclusive
 * comissão), com a data do pagamento no banco.
 */
@Injectable()
export class BoletoCoraService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BoletoCoraService.name);
  private timer: NodeJS.Timeout | null = null;
  private inicial: NodeJS.Timeout | null = null;
  private rodando = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly receber: ContasReceberService,
    private readonly extrato: ExtratoService,
  ) {}

  onModuleInit() {
    if (process.env.JEST_WORKER_ID || process.env.BOLETO_CORA_AUTO === 'off') return;
    const tick = () => this.sincronizar().catch((e) => this.logger.error(`Sincronização Cora: ${(e as Error).message}`));
    this.inicial = setTimeout(tick, 2 * 60 * 1000);
    this.timer = setInterval(tick, 30 * 60 * 1000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.inicial) clearTimeout(this.inicial);
  }

  /** Emite o boleto do título na conta Cora e guarda no ERP. */
  async emitir(contaReceberId: number, empresaId: number, contaBancariaId: number, usuario: string) {
    const t = await this.prisma.contaReceber.findFirst({
      where: { id: contaReceberId, empresaId },
      include: { boletos: { where: { status: { in: ['gerado', 'remessa', 'registrado'] } }, select: { id: true, status: true, nossoNumero: true } } },
    });
    if (!t) throw new NotFoundException(`Título ${contaReceberId} não encontrado.`);
    if (t.boletos.length) throw new BadRequestException(`O título já tem boleto ${t.boletos[0].status} (nosso nº ${t.boletos[0].nossoNumero}).`);
    const saldo = Number(t.valor.minus(t.pago));
    if (saldo <= 0) throw new BadRequestException('Título já quitado.');
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    if (new Date(t.vencimento) < hoje) throw new BadRequestException('Vencimento no passado — ajuste a data antes de emitir o boleto.');
    const c = await this.prisma.cliente.findUnique({ where: { id: t.clienteId } });
    if (!c) throw new NotFoundException('Cliente do título não encontrado.');
    const doc = dig(c.cnpjCpf);
    const faltas: string[] = [];
    if (!(doc.length === 11 || doc.length === 14)) faltas.push('CPF/CNPJ');
    if (!c.logradouro) faltas.push('endereço');
    if (!c.municipio) faltas.push('cidade');
    if (!c.uf) faltas.push('UF');
    if (dig(c.cep).length !== 8) faltas.push('CEP');
    if (faltas.length) throw new BadRequestException(`Cadastro do cliente sem ${faltas.join(', ')}.`);
    const conta = await this.prisma.contaBancaria.findFirst({ where: { id: contaBancariaId, empresaId } });
    if (!conta) throw new NotFoundException('Conta bancária não encontrada.');

    const nota = t.notaFiscalId ? await this.prisma.notaFiscal.findUnique({ where: { id: t.notaFiscalId }, select: { numero: true } }) : null;
    const ref = nota ? `NF-e ${nota.numero}` : t.documento || `Título ${t.id}`;
    const termos: Record<string, unknown> = { due_date: t.vencimento.toISOString().slice(0, 10) };
    if (conta.multaPercent && Number(conta.multaPercent) > 0) termos.fine = { rate: Number(conta.multaPercent) };
    if (conta.jurosMensal && Number(conta.jurosMensal) > 0) termos.interest = { rate: Number(conta.jurosMensal) };
    // Sem e-mail do pagador: o Cora não avisa o cliente sozinho — o envio é decisão de quem cobra.
    const corpo = {
      code: `CR${t.id}`,
      customer: {
        name: c.nome.slice(0, 60),
        document: { identity: doc, type: doc.length === 11 ? 'CPF' : 'CNPJ' },
        address: { street: c.logradouro, number: c.numeroEndereco || 'S/N', district: c.bairro || '', city: c.municipio, state: c.uf, complement: '', zip_code: dig(c.cep) },
      },
      services: [{ name: ref, description: ref, amount: Math.round(saldo * 100) }],
      payment_terms: termos,
      payment_forms: ['BANK_SLIP', 'PIX'],
    };
    const cora = await this.extrato.coraDaConta(contaBancariaId, empresaId);
    const inv = await cora.emitirCobranca(corpo, randomUUID());
    const b = await this.gravar(inv, t.id, empresaId, contaBancariaId, usuario);
    await this.prisma.contaReceber.update({ where: { id: t.id }, data: { formaCobranca: 'boleto' } });
    return b;
  }

  /** Guarda no ERP um boleto que já foi emitido no Cora (pelo id inv_...). */
  async registrarExistente(contaReceberId: number, empresaId: number, contaBancariaId: number, coraId: string, usuario: string) {
    const t = await this.prisma.contaReceber.findFirst({ where: { id: contaReceberId, empresaId } });
    if (!t) throw new NotFoundException(`Título ${contaReceberId} não encontrado.`);
    const ja = await this.prisma.boleto.findFirst({ where: { provedor: 'cora', externoId: coraId } });
    if (ja) return ja;
    const cora = await this.extrato.coraDaConta(contaBancariaId, empresaId);
    const inv = await cora.consultarCobranca(coraId);
    return this.gravar(inv, t.id, empresaId, contaBancariaId, usuario);
  }

  private gravar(inv: CoraCobranca, contaReceberId: number, empresaId: number, contaBancariaId: number, usuario: string) {
    const bs = inv.payment_options?.bank_slip ?? {};
    if (!bs.our_number) throw new BadRequestException('O Cora não devolveu o nosso número do boleto.');
    return this.prisma.boleto.create({
      data: {
        empresaId, contaBancariaId, contaReceberId, provedor: 'cora', externoId: inv.id,
        nossoNumero: bs.our_number, seuNumero: inv.code ?? `CR${contaReceberId}`,
        valor: new Prisma.Decimal((Number(inv.total_amount ?? 0) / 100).toFixed(2)),
        vencimento: new Date(`${inv.payment_terms?.due_date}T12:00:00Z`),
        status: 'registrado', linhaDigitavel: bs.digitable ?? null, codigoBarras: bs.barcode ?? null,
        pdfUrl: bs.url ?? null, pixCopiaCola: inv.pix?.emv ?? null, ocorrencia: `Cora: ${inv.status}`, criadoPor: usuario,
      },
    });
  }

  /**
   * Pergunta ao Cora a situação de cada boleto em aberto e baixa os pagos.
   * Idempotente: boleto já pago não é baixado de novo; título já quitado à mão
   * só tem o boleto marcado como pago.
   */
  async sincronizar(empresaId?: number) {
    if (this.rodando) return { consultados: 0, baixados: 0, itens: [], aviso: 'já em andamento' };
    this.rodando = true;
    try {
      const abertos = await this.prisma.boleto.findMany({
        where: { provedor: 'cora', status: { in: ['gerado', 'registrado'] }, externoId: { not: null }, ...(empresaId ? { empresaId } : {}) },
        include: { contaReceber: true },
        orderBy: { id: 'asc' },
      });
      const itens: Array<Record<string, unknown>> = [];
      let baixados = 0;
      const fontes = new Map<string, Awaited<ReturnType<ExtratoService['coraDaConta']>>>();
      for (const b of abertos) {
        const item: Record<string, unknown> = { boletoId: b.id, contaReceberId: b.contaReceberId, nossoNumero: b.nossoNumero };
        try {
          const chave = `${b.empresaId}:${b.contaBancariaId}`;
          if (!fontes.has(chave)) fontes.set(chave, await this.extrato.coraDaConta(b.contaBancariaId, b.empresaId));
          const inv = await fontes.get(chave)!.consultarCobranca(b.externoId!);
          const t = b.contaReceber;
          const d = decidirCora(inv, Number(t.valor.minus(t.pago)));
          item.status = inv.status;
          if (d.acao === 'baixar') {
            await this.receber.baixar(t.id, b.empresaId, d.baixa, d.juros, false, d.em);
            await this.prisma.boleto.update({ where: { id: b.id }, data: { status: 'pago', valorPago: new Prisma.Decimal(d.recebido.toFixed(2)), pagoEm: d.em, ocorrencia: `Cora: ${inv.status}` } });
            await this.prisma.log.create({ data: { usuario: 'Sistema (Cora)', acao: 'Baixa automática (boleto Cora)', entidade: 'ContaReceber', entidadeId: String(t.id), detalhe: `Boleto ${b.nossoNumero} pago em ${d.em.toISOString().slice(0, 10)}: R$ ${d.baixa.toFixed(2)}${d.juros > 0 ? ' + juros R$ ' + d.juros.toFixed(2) : ''}.` } });
            baixados++;
            item.resultado = `BAIXADO R$ ${d.baixa.toFixed(2)}${d.juros > 0 ? ' + juros R$ ' + d.juros.toFixed(2) : ''}`;
          } else if (d.acao === 'ja_quitado') {
            await this.prisma.boleto.update({ where: { id: b.id }, data: { status: 'pago', valorPago: new Prisma.Decimal(d.recebido.toFixed(2)), pagoEm: d.em, ocorrencia: `Cora: ${inv.status} (título já estava quitado)` } });
            item.resultado = 'pago no Cora; título já estava quitado';
          } else if (d.acao === 'cancelado') {
            await this.prisma.boleto.update({ where: { id: b.id }, data: { status: 'baixado', ocorrencia: `Cora: ${inv.status}` } });
            item.resultado = 'cancelado no Cora';
          } else {
            if (b.ocorrencia !== `Cora: ${inv.status}`) await this.prisma.boleto.update({ where: { id: b.id }, data: { ocorrencia: `Cora: ${inv.status}` } });
            item.resultado = 'aguardando pagamento';
          }
        } catch (e) {
          item.resultado = 'ERRO: ' + (e as Error).message;
        }
        itens.push(item);
      }
      if (abertos.length) this.logger.log(`Cora: ${abertos.length} boleto(s) consultado(s), ${baixados} baixa(s).`);
      return { consultados: abertos.length, baixados, itens };
    } finally {
      this.rodando = false;
    }
  }
}
