import { randomInt } from 'crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../auth/auth.types';
import { NotasEntradaService } from '../notas-entrada/notas-entrada.service';
import { CreateNotaEntradaDto } from '../notas-entrada/dto/create-nota-entrada.dto';
import { lerNfeXml } from './email/nfe-xml';
import { Aprovacao } from './email/regras';

/**
 * ENTRADA DE NF DE FORNECEDOR PELA BIA (Telegram).
 *
 * Regra do Herberth (15/12/2026): ela prepara a entrada, mas SEMPRE confirma
 * com ele se a nota já está paga e qual foi a forma de pagamento. Por isso a
 * entrada nunca sai da conversa com a IA: a Bia posta o resumo com um código e
 * só o próprio dono, escrevendo "ENTRADA NF <código> PAGO PIX" (ou "A PAGAR
 * BOLETO"), dispara o lançamento — o mesmo da tela Notas de Entrada.
 */
type ConfirmacaoEntrada = Extract<Aprovacao, { tipo: 'entrada_nf' }>;

export interface DadosEntrada {
  chave: string;
  numero: string;
  serie: string;
  emitenteNome: string;
  emitenteCnpj: string;
  filialId: number | null;
  emissao: string | null;
  valor: number;
  valorItens: number;
  duplicatas: Array<{ numero: string; vencimento: string; valor: number }>;
  itens: Array<{ descricao: string; codigoFornecedor?: string; ncm?: string; quantidade: number; unidade: string; valorUnit: number }>;
  /** Títulos que já existiam no contas a pagar com a chave (lançados pelo e-mail). */
  contasExistentes: number[];
}

const VALE_MS = 15 * 864e5;
type NotaSefaz = { chave: string; numero: string | number; emitente: string; valor: number; data: string | null; situacao: string; importada: boolean };
const so = (s: unknown) => String(s ?? '').replace(/\D/g, '');
const dinheiro = (v: number) => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dataBR = (iso?: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '—');

@Injectable()
export class NfEntradaEquipeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notas: NotasEntradaService,
  ) {}

  /** NF-e emitidas contra o nosso CNPJ que ainda não tiveram entrada no ERP. */
  async pendentes(empresaId: number) {
    const r = await this.notas.sefazListar(empresaId);
    if (!r.ok) return { erro: `Não consegui consultar a SEFAZ agora: ${r.motivo}` };
    const faltam = (r.notas as NotaSefaz[]).filter((n) => !n.importada && !/cancel/i.test(String(n.situacao)));
    return {
      quantidade: faltam.length,
      notas: faltam.slice(0, 30).map((n) => ({ numero: n.numero, fornecedor: n.emitente, valor: n.valor, data: n.data, chave: n.chave })),
      obs: 'Para dar entrada numa delas use preparar_entrada_nf com a chave.',
    };
  }

  async preparar(
    empresaId: number,
    entrada: { chave?: string; numero?: string; xml?: string },
    chatId: string,
  ): Promise<{ ok: false; erro: string } | { ok: true; codigo: string; resumo: string; comoConfirmar: string }> {
    let xml = entrada.xml;
    if (!xml) {
      let chave = so(entrada.chave);
      if (chave.length !== 44 && so(entrada.numero)) {
        const r = await this.notas.sefazListar(empresaId);
        if (!r.ok) return { ok: false, erro: `Não consegui consultar a SEFAZ: ${r.motivo}` };
        const num = so(entrada.numero).replace(/^0+/, '');
        const achou = (r.notas as NotaSefaz[]).filter((n) => so(n.numero).replace(/^0+/, '') === num);
        if (achou.length > 1) return { ok: false, erro: `Há ${achou.length} NF com o número ${num} na SEFAZ (${achou.map((n) => n.emitente).join(', ')}). Diga de qual fornecedor ou mande a chave.` };
        if (!achou.length) return { ok: false, erro: `Não achei a NF ${num} na lista da SEFAZ. Mande a chave de 44 dígitos ou o XML.` };
        chave = achou[0].chave;
      }
      if (chave.length !== 44) return { ok: false, erro: 'Preciso da chave de 44 dígitos, do número da NF (se ela estiver na SEFAZ) ou do XML mandado aqui no chat.' };
      xml = (await this.notas.xmlRecebida(empresaId, chave)) ?? undefined;
      if (!xml) return { ok: false, erro: 'A SEFAZ ainda não liberou o XML completo desta NF. Tente de novo mais tarde ou mande o XML aqui.' };
    }
    const n = lerNfeXml(xml);
    if (!n) return { ok: false, erro: 'O arquivo não é o XML de uma NF-e válida.' };

    const filiais = await this.prisma.filial.findMany({ where: { empresaId }, select: { id: true, cnpj: true } });
    const empresa = await this.prisma.empresa.findUnique({ where: { id: empresaId }, select: { cnpj: true } });
    const filial = filiais.find((f) => so(f.cnpj) === n.destinatarioCnpj);
    if (!filial && so(empresa?.cnpj) !== n.destinatarioCnpj) {
      return { ok: false, erro: `Esta NF não é para nós: o destinatário é o CNPJ ${n.destinatarioCnpj}.` };
    }
    if (await this.prisma.notaEntrada.findUnique({ where: { chave: n.chave }, select: { id: true } })) {
      return { ok: false, erro: `A NF ${n.numero} de ${n.emitenteNome} já teve entrada no ERP.` };
    }
    const itens = this.notas.extrairItensXml(xml)
      .filter((it) => it.quantidade > 0)
      .map((it) => ({
        descricao: it.descricao.slice(0, 200),
        codigoFornecedor: it.codigo?.slice(0, 60) || undefined,
        ncm: it.ncm?.slice(0, 8) || undefined,
        quantidade: Math.round(it.quantidade * 1000) / 1000,
        unidade: (it.unidade || 'un').slice(0, 10),
        valorUnit: Math.round(it.valorUnit * 10000) / 10000,
      }));
    if (!itens.length) return { ok: false, erro: 'Não achei os itens no XML desta NF.' };
    const contas = await this.prisma.contaPagar.findMany({ where: { empresaId, referencia: { contains: n.chave } }, select: { id: true } });

    const dados: DadosEntrada = {
      chave: n.chave, numero: n.numero, serie: n.serie,
      emitenteNome: n.emitenteNome, emitenteCnpj: n.emitenteCnpj,
      filialId: filial?.id ?? null, emissao: n.emissao, valor: n.valor,
      valorItens: Math.round(itens.reduce((s, it) => s + it.quantidade * it.valorUnit, 0) * 100) / 100,
      duplicatas: n.duplicatas, itens, contasExistentes: contas.map((c) => c.id),
    };
    // Um código por NF: pedir de novo invalida o anterior (não sobram dois códigos vivos).
    await this.prisma.equipeEmailAcao.updateMany({
      where: { empresaId, tipo: 'entrada_nf', estado: 'aguardando', dados: { path: ['chave'], equals: n.chave } },
      data: { estado: 'cancelado' },
    });
    const codigo = await this.novoCodigo();
    await this.prisma.equipeEmailAcao.create({
      data: { empresaId, vistoId: 0, tipo: 'entrada_nf', codigo, chatId, expiraEm: new Date(Date.now() + VALE_MS), dados: dados as object },
    });

    const lista = itens.slice(0, 8).map((it) => `• ${it.descricao} — ${it.quantidade} ${it.unidade} × ${dinheiro(it.valorUnit)}`);
    if (itens.length > 8) lista.push(`• … e mais ${itens.length - 8} item(ns)`);
    const resumo = [
      `🧾 Entrada da NF ${n.numero}${n.serie ? `/${n.serie}` : ''} · ${n.emitenteNome} (CNPJ ${n.emitenteCnpj})`,
      `Emitida em ${dataBR(n.emissao)} · total da nota ${dinheiro(n.valor)}${Math.abs(dados.valorItens - n.valor) > 0.01 ? ` (os itens somam ${dinheiro(dados.valorItens)}; a diferença é frete/imposto)` : ''}`,
      ...lista,
      n.duplicatas.length ? `Duplicatas: ${n.duplicatas.map((d) => `${dataBR(d.vencimento)} ${dinheiro(d.valor)}`).join(' · ')}` : 'A nota não traz duplicatas (vencimento).',
      contas.length
        ? '📌 Esta NF JÁ está no contas a pagar (lançada pelo e-mail): não vou gerar outro título.'
        : 'Vai gerar o título no contas a pagar (categoria "A classificar").',
      'Os itens entram no estoque (o que não tiver cadastro vira matéria-prima nova). As etiquetas e o endereço ficam para a tela Notas de Entrada.',
    ].join('\n');
    const comoConfirmar = [
      `Antes de lançar, Herberth, me confirma o pagamento respondendo:`,
      `• Já pago: ENTRADA NF ${codigo} PAGO <forma> (ex.: PIX Itaú, boleto, cartão, transferência)`,
      `• A pagar: ENTRADA NF ${codigo} A PAGAR <forma>${n.duplicatas.length ? '' : ' <vencimento dd/mm/aaaa>'}`,
      'Se não for para dar entrada no estoque, acrescente "SEM ESTOQUE".',
    ].join('\n');
    return { ok: true, codigo, resumo, comoConfirmar };
  }

  /**
   * O que falta na resposta do Herberth — checado ANTES de gastar o código,
   * para ele só repetir a frase completa.
   */
  falta(dadosJson: unknown, c: ConfirmacaoEntrada): string | null {
    const d = dadosJson as DadosEntrada;
    if (!c.forma) return `Faltou a forma de pagamento. Ex.: ENTRADA NF ${c.codigo} ${c.pago ? 'PAGO PIX Itaú' : 'A PAGAR BOLETO'}`;
    if (!c.pago && !d?.duplicatas?.length && !c.vencimento && !d?.contasExistentes?.length) {
      return `A nota não traz vencimento: diga a data. Ex.: ENTRADA NF ${c.codigo} A PAGAR ${c.forma} 20/01/2027`;
    }
    return null;
  }

  /** Lança a entrada (mesmo caminho da tela Notas de Entrada) com o pagamento que o dono informou. */
  async executar(dadosJson: unknown, user: AuthUser, c: ConfirmacaoEntrada): Promise<string> {
    const d = dadosJson as DadosEntrada;
    if (!d?.chave || !d.itens?.length) throw new Error('os dados da NF não estão mais aqui; peça para eu preparar de novo');
    const falta = this.falta(d, c);
    if (falta) throw new Error(falta);
    if (await this.prisma.notaEntrada.findUnique({ where: { chave: d.chave }, select: { id: true } })) {
      throw new Error(`a NF ${d.numero} já teve entrada no ERP — não dupliquei`);
    }
    // Confere de novo: o e-mail pode ter lançado o título depois do resumo.
    const contasAgora = await this.prisma.contaPagar.findMany({ where: { empresaId: user.empresaId, referencia: { contains: d.chave } }, select: { id: true } });
    const gerarConta = contasAgora.length === 0;
    const hoje = new Date().toISOString().slice(0, 10);
    const dto: CreateNotaEntradaDto = {
      numero: d.numero,
      serie: d.serie || undefined,
      chave: d.chave,
      cnpjEmitente: d.emitenteCnpj,
      nomeEmitente: d.emitenteNome.slice(0, 150),
      emitidaEm: d.emissao ?? undefined,
      filialId: d.filialId ?? undefined,
      itens: d.itens,
      lancarEstoque: !c.semEstoque,
      gerarContaPagar: gerarConta,
      categoria: 'A classificar',
      obs: `Entrada pela Bia (Telegram). Pagamento confirmado por ${user.usuario}: ${c.pago ? 'JÁ PAGO' : 'A PAGAR'} · ${c.forma}.`.slice(0, 500),
    };
    if (gerarConta) {
      if (d.duplicatas.length > 1 && !c.vencimento) dto.parcelas = d.duplicatas.map((x) => ({ vencimento: x.vencimento, valor: x.valor }));
      else dto.vencimento = c.vencimento ?? d.duplicatas[0]?.vencimento ?? (c.pago ? hoje : undefined);
      if (c.pago) { dto.pago = true; dto.bancoPagto = c.forma.slice(0, 80); }
    }
    const r = await this.notas.create(dto, user.empresaId, `${user.usuario} (via Bia)`);
    const partes = [
      `✅ Entrada da NF ${d.numero} (${d.emitenteNome}) registrada${c.semEstoque ? ' sem mexer no estoque' : `: ${d.itens.length} item(ns) no estoque`}.`,
      gerarConta
        ? (c.pago ? `Título lançado JÁ QUITADO · ${c.forma}.` : `Título a pagar gerado · ${c.forma}${dto.parcelas ? ` · ${dto.parcelas.length} parcelas` : ` · vence ${dataBR(dto.vencimento)}`}.`)
        : `O título já estava no contas a pagar (veio pelo e-mail); não dupliquei.${c.pago ? ' Ele continua EM ABERTO: a baixa do pagamento é com você no ERP.' : ''}`,
      r.ocsBaixadas?.length ? `Ordem de compra recebida: ${r.ocsBaixadas.join(', ')}.` : '',
      r.pedidosLiberados?.length ? `Pedido liberado para expedição: ${r.pedidosLiberados.join(', ')}.` : '',
      c.semEstoque ? '' : 'Falta gerar as etiquetas/endereço na tela Notas de Entrada.',
    ];
    return partes.filter(Boolean).join('\n');
  }

  private async novoCodigo(): Promise<string> {
    for (;;) {
      const c = String(randomInt(100000, 1000000));
      if (!(await this.prisma.equipeEmailAcao.findUnique({ where: { codigo: c }, select: { id: true } }))) return c;
    }
  }
}
