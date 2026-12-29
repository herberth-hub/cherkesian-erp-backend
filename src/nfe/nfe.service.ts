import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cliente, Filial, Fornecedor, NFeStatus, NotaFiscal, Pedido, PedidoItem, Prisma, Produto, Transportadora } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { garantirItensDaExpedicao, mensagemPendencias } from '../expedicoes/itens-expedicao';
import { EmailService } from '../email/email.service';
import { renderPreviaNfe, PreviaNfeData } from './nfe-previa.renderer';
import { conferirQuantidades } from './quantidade-item';
import { decidirCancelamentoDeEnvio, RespostaProvedor } from './cancelar-envio';
import { camposDestinatario, prepararReenvio } from './reenviar';
import { linhasDisponiveis, montarItensDevolucao, totalItens } from './devolucao-parcial';
import { devolucaoPeloFilho } from './desmembramento';

/** Só dígitos (CNPJ/CPF/CEP/telefone). */
const digitos = (v?: string | null) => (v ?? '').replace(/\D/g, '');

/**
 * Integração de NF-e (SPEC §1 · módulo isolado plugado na API).
 *
 * Numeração: usa Empresa.nfeSerie + Empresa.nfeProximoNumero (para continuar
 * de onde o sistema anterior parou); incrementa a cada emissão bem-sucedida.
 *
 * Provedor: com FOCUS_NFE_TOKEN emite via Focus NFe (o emitente e o
 * certificado A1 ficam configurados no painel do provedor); sem token, gera
 * uma nota `simulada` e devolve o payload que SERIA enviado (para a
 * contabilidade revisar CST/CFOP/alíquotas antes de ir a produção).
 */
@Injectable()
export class NfeService {
  private readonly logger = new Logger(NfeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
  ) {}

  async listar(empresaId: number) {
    const notas = await this.prisma.notaFiscal.findMany({ where: { empresaId }, orderBy: { id: 'desc' } });
    // Resolve o DESTINATÁRIO de cada nota p/ facilitar a identificação na lista:
    //  • venda: pedido → cliente (nome + e-mail); sem pedido, expedição → cliente.
    //  • remessa p/ industrialização: fornecedor (facção).
    const pedidoIds = [...new Set(notas.map((n) => n.pedidoId).filter((x): x is number => x != null))];
    const expIds = [...new Set(notas.filter((n) => n.pedidoId == null).map((n) => n.expedicaoId).filter((x): x is number => x != null))];
    const fornIds = [...new Set(notas.map((n) => n.fornecedorId).filter((x): x is number => x != null))];
    const [peds, exps, forns] = await Promise.all([
      pedidoIds.length ? this.prisma.pedido.findMany({ where: { id: { in: pedidoIds } }, select: { id: true, cliente: { select: { nome: true, email: true } } } }) : [],
      expIds.length ? this.prisma.expedicao.findMany({ where: { id: { in: expIds } }, select: { id: true, clienteId: true } }) : [],
      fornIds.length ? this.prisma.fornecedor.findMany({ where: { id: { in: fornIds } }, select: { id: true, nome: true } }) : [],
    ]);
    const cliIds = [...new Set(exps.map((e) => e.clienteId))];
    const clis = cliIds.length ? await this.prisma.cliente.findMany({ where: { id: { in: cliIds } }, select: { id: true, nome: true, email: true } }) : [];
    const porCli = new Map(clis.map((c) => [c.id, { nome: c.nome, email: c.email }]));
    const porPedido = new Map(peds.map((p) => [p.id, p.cliente]));
    const porExp = new Map(exps.map((e) => [e.id, porCli.get(e.clienteId) ?? null]));
    const porForn = new Map(forns.map((f) => [f.id, f.nome]));
    return notas.map((n) => {
      const cli = n.pedidoId != null ? porPedido.get(n.pedidoId) : n.expedicaoId != null ? porExp.get(n.expedicaoId) : null;
      let nome = n.tipo === 'remessa' && n.fornecedorId != null ? porForn.get(n.fornecedorId) ?? null : cli?.nome ?? null;
      let email = cli?.email ?? null;
      // DESTINATÁRIO AVULSO: a nota não tem cliente nem pedido, mas o nome está no
      // payload gravado na emissão. Sem isto a nota aparece sem destinatário na lista
      // e não é achada pela busca — foi o caso da 1/002812.
      if (!nome && n.payloadJson) {
        const p = n.payloadJson as Record<string, unknown>;
        const avulso = typeof p.nome_destinatario === 'string' ? p.nome_destinatario.trim() : '';
        if (avulso) nome = avulso;
        if (!email && typeof p.email_destinatario === 'string' && p.email_destinatario.trim()) email = p.email_destinatario.trim();
      }
      return { ...n, clienteNome: nome, clienteEmail: email };
    });
  }

  async emitir(
    expedicaoId: number,
    empresaId: number,
    usuario: string,
    transporte?: { volumes?: number; especie?: string; pesoLiquido?: number; pesoBruto?: number; dimensoes?: string; transportadoraId?: number; placaVeiculo?: string; modalidadeFrete?: number; valorFrete?: number },
  ) {
    let exp = await this.prisma.expedicao.findUnique({ where: { id: expedicaoId } });
    if (!exp) throw new NotFoundException(`Expedição ${expedicaoId} não encontrada.`);
    const cliente = await this.prisma.cliente.findUnique({ where: { id: exp.clienteId } });
    if (!cliente || cliente.empresaId !== empresaId) {
      throw new NotFoundException(`Expedição ${expedicaoId} não encontrada.`);
    }
    const jaEmitida = await this.prisma.notaFiscal.findFirst({
      where: { expedicaoId, status: { in: ['pendente', 'autorizada', 'simulada'] } },
    });
    if (jaEmitida) throw new ConflictException(`Expedição já possui a nota ${jaEmitida.numero}.`);

    let pedido = exp.pedidoId
      ? await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true } })
      : null;

    // Destinatário: por padrão é o cliente. Se o pedido aponta uma UNIDADE do cliente
    // COM CNPJ próprio, a NF é emitida para essa unidade (nome + dados fiscais dela).
    let destinatario = cliente;
    if (pedido?.clienteUnidadeId) {
      const uni = await this.prisma.clienteUnidade.findUnique({ where: { id: pedido.clienteUnidadeId } });
      if (uni && uni.clienteId === cliente.id && uni.cnpjCpf) {
        destinatario = {
          ...cliente,
          nome: uni.nome || cliente.nome,
          cnpjCpf: uni.cnpjCpf,
          inscricaoEstadual: uni.inscricaoEstadual ?? cliente.inscricaoEstadual,
          indicadorIE: uni.indicadorIE ?? cliente.indicadorIE,
          logradouro: uni.logradouro ?? cliente.logradouro,
          numeroEndereco: uni.numeroEndereco ?? cliente.numeroEndereco,
          bairro: uni.bairro ?? cliente.bairro,
          municipio: uni.municipio ?? cliente.municipio,
          codMunicipio: uni.codMunicipio ?? cliente.codMunicipio,
          uf: uni.uf ?? cliente.uf,
          cep: uni.cep ?? cliente.cep,
          email: uni.email ?? cliente.email,
        };
      }
    }
    // A NF leva o que a EXPEDIÇÃO leva — nunca "o pedido, na dúvida".
    //
    // Expedição gerada pelo pedido tem o retrato em exp.itens. A criada pelo
    // formulário manual não tinha, e aí a nota saía com o pedido INTEIRO: a
    // EXP-0212 conferiu e despachou 15 peças do PV109 e a NF ia com as 244.
    // Agora, sem retrato e levando só parte do pedido, vale o que foi CONFERIDO
    // (o retrato é gravado aqui, e o resto do fluxo segue como numa parcial).
    // Se o conferido não casa com o pedido, a emissão PARA e diz o motivo.
    const resolvido = await garantirItensDaExpedicao(this.prisma, exp, pedido, usuario, 'pela conferência, ao emitir a NF-e');
    if (resolvido.pendencias.length) {
      throw new BadRequestException(mensagemPendencias(exp.numero, resolvido.pendencias));
    }
    if (resolvido.gravou) {
      // O retrato mexeu no expedido do pedido: recarrega os dois para o
      // desmembramento (PVxxx-N) abater do pai com os números de agora.
      exp = (await this.prisma.expedicao.findUnique({ where: { id: expedicaoId } }))!;
      pedido = await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId! }, include: { itens: true } });
    }
    const snap = exp.itens as Array<{ produtoId: number | null; descricao: string; cor?: string | null; quantidade: number; valorUnit: number; grade?: Record<string, number> | null }> | null;
    let itens: Array<{ produtoId: number | null; descricao: string; cor?: string | null; quantidade: number; valorUnit: Prisma.Decimal; grade?: Record<string, number> | null }>;
    let valor: Prisma.Decimal;
    if (snap && snap.length) {
      itens = snap.map((s) => ({ produtoId: s.produtoId ?? null, descricao: s.descricao, cor: s.cor ?? null, quantidade: s.quantidade, valorUnit: new Prisma.Decimal(s.valorUnit), grade: s.grade ?? null }));
      valor = itens.reduce((acc, it) => acc.plus(it.valorUnit.mul(it.quantidade)), new Prisma.Decimal(0));
    } else {
      // Sem retrato só chega aqui a expedição que leva o pedido inteiro.
      itens = (pedido?.itens ?? []) as typeof itens;
      valor = pedido?.valorTotal ?? new Prisma.Decimal(0);
    }

    // Emitente = filial do pedido; se não houver, a matriz da empresa.
    let filial = pedido?.filialId
      ? await this.prisma.filial.findUnique({ where: { id: pedido.filialId } })
      : null;
    if (!filial) filial = await this.prisma.filial.findFirst({ where: { empresaId, matriz: true }, orderBy: { id: 'asc' } });
    if (!filial) throw new NotFoundException('Nenhum CNPJ emissor configurado. Cadastre a matriz em Filiais (Config. Fiscal).');

    // Token: o da filial tem prioridade; senão, o global do ambiente.
    const token = this.tokenDaFilial(filial);

    // Validação fiscal mínima só quando vai emitir DE VERDADE (com provedor).
    if (token) {
      const faltas = this.validarFiscal(filial, destinatario, itens.length);
      if (faltas.length) {
        throw new BadRequestException(
          'Dados fiscais incompletos para emissão real: ' + faltas.join('; ') + '.',
        );
      }
    }

    const serie = filial.nfeSerie;
    const numeroSeq = filial.nfeProximoNumero;
    const numeroNota = `${serie}/${String(numeroSeq).padStart(6, '0')}`;
    // BONIFICAÇÃO: pedido de brinde/doação — NF sai como REMESSA DE BONIFICAÇÃO
    // (CFOP 5910/6910, sem cobrança) e NÃO gera conta a receber.
    const bonificacao = !!pedido?.bonificacao;
    // VENDA FUTURA: se o pedido (ou a família pai/filhos) já tem NF de faturamento,
    // a venda JÁ foi cobrada e já gerou imposto. Esta NF só acompanha a entrega —
    // não lança a receber nem imprime duplicata, senão cobra o cliente duas vezes.
    const futura = bonificacao ? null : await this.faturamentoDeVendaFutura(exp.pedidoId, pedido?.pedidoPaiId);
    // Frete cobrado do cliente (R$): informado na emissão (prioridade) ou o do pedido.
    // Entra no total da NF e no contas a receber.
    const vFrete = bonificacao ? 0 : Number(transporte?.valorFrete != null ? transporte.valorFrete : (pedido?.valorFrete ?? 0));
    const valorComFrete = vFrete > 0 ? valor.plus(vFrete) : valor;
    // Cobrança/vencimento a partir da forma de pagamento do pedido (aparece no DANFE).
    //
    // Se a mercadoria saiu antes da nota e a expedição já lançou os títulos,
    // as parcelas da NF são ESSES títulos (valor e vencimento reais) — e não
    // uma conta refeita a partir da forma de pagamento, que diria outra data.
    const cobranca = (bonificacao || futura)
      ? { duplicatas: undefined, primeiroVenc: new Date(), venctoTxt: undefined as string | undefined }
      : ((await this.cobrancaDosTitulosDoDespacho(empresaId, exp.pedidoId, exp.numero, Number(valorComFrete)))
        ?? this.duplicatasDePedido(pedido?.formaPagamento, Number(valorComFrete)));
    // Venda a prazo não sai sem parcelamento (ver parcelamentoTxt).
    if (pedido && !bonificacao && !futura) this.exigirParcelamento(pedido.numero, pedido.formaPagamento, cobranca.duplicatas);
    const infoAdic = [
      // Nosso nº do pedido de venda — facilita rastrear o pedido de origem a partir da NF.
      pedido?.numero ? `Pedido de venda: ${pedido.numero}` : null,
      pedido?.obs ? pedido.obs.trim() : null,
      pedido?.ordemCompraCliente ? `Pedido de compra do cliente: ${pedido.ordemCompraCliente}` : null,
      pedido?.formaPagamento ? `Forma de pagamento: ${pedido.formaPagamento}` : null,
      transporte?.dimensoes ? `Dimensoes (C x L x A): ${transporte.dimensoes.trim()}` : null,
      cobranca.venctoTxt,
      // Entrega de venda futura: aponta a NF que já faturou, p/ a contabilidade e o cliente
      // não lerem esta nota como uma segunda venda.
      futura ? `Entrega referente a NF de venda futura ${futura.numero} — mercadoria ja faturada, sem nova cobranca` : null,
      // Bonificação/doação não gera cobrança — não faz sentido pedir pagamento.
      (bonificacao || futura) ? null : this.dadosPagamentoTxt(filial),
    ].filter(Boolean).join(' | ') || undefined;
    // Grade de tamanhos → vai na DESCRIÇÃO de cada item (aparece na tabela de
    // produtos do DANFE, p/ conferência no recebimento).
    const itensNf = this.explodirPorTamanho(itens.map((it) => ({ descricao: this.descComCor(it.descricao, (it as { cor?: string | null }).cor), quantidade: it.quantidade, valorUnit: it.valorUnit, produtoId: it.produtoId, grade: (it as { grade?: Record<string, number> | null }).grade })));
    // Transportadora cadastrada (dados do quadro TRANSPORTADOR do DANFE).
    let transportadora: Transportadora | null = null;
    if (transporte?.transportadoraId) {
      transportadora = await this.prisma.transportadora.findUnique({ where: { id: transporte.transportadoraId } });
      if (transportadora && transportadora.empresaId !== empresaId) transportadora = null;
    }
    // Modalidade do frete: usa a informada; senão o campo do pedido (CIF=0/FOB=1); senão sem frete.
    const freteTxt = (pedido?.frete || '').toLowerCase();
    const modFrete = transporte?.modalidadeFrete != null
      ? transporte.modalidadeFrete
      : (/cif/.test(freteTxt) ? 0 : /fob/.test(freteTxt) ? 1 : ((transportadora || exp.transportadora) ? 0 : 9));
    const payload = await this.montarPayload(filial, destinatario, exp, itensNf, serie, numeroSeq, valorComFrete, infoAdic, {
      duplicatas: cobranca.duplicatas,
      frete: vFrete > 0 && modFrete === 9 ? 0 : modFrete,
      valorFrete: vFrete,
      volumes: transporte?.volumes,
      especie: transporte?.especie,
      pesoLiquido: transporte?.pesoLiquido,
      pesoBruto: transporte?.pesoBruto,
      placa: transporte?.placaVeiculo,
      transportadora: transportadora ? {
        nome: transportadora.nome, cnpjCpf: transportadora.cnpjCpf, inscricaoEstadual: transportadora.inscricaoEstadual,
        logradouro: transportadora.logradouro, municipio: transportadora.municipio, uf: transportadora.uf,
        placaVeiculo: transportadora.placaVeiculo, ufVeiculo: transportadora.ufVeiculo, rntc: transportadora.rntc,
      } : undefined,
      bonificacao,
      // ENTREGA de venda futura: a saída NÃO é uma venda nova. O CFOP é o de
      // "venda originada de encomenda para entrega futura" — 5116 interno, 6116
      // interestadual (o ajustarCfop vira o 5 em 6). Antes saía como 5101/6101
      // (venda comum) e a contabilidade lia a mesma mercadoria como vendida duas
      // vezes: uma no faturamento, outra na entrega.
      ...(futura ? { cfopOverride: '5116' } : {}),
    });
    // Referência à NF de venda futura DENTRO do XML (não só no texto das
    // informações complementares) — é o que amarra a entrega ao faturamento
    // para a SEFAZ e para o fisco do cliente.
    // A chave vai SÓ COM OS DÍGITOS. No banco ela é gravada com o prefixo "NFe"
    // (47 caracteres) e o refNFe do schema aceita exatamente 44 dígitos — mandar
    // a chave crua derrubava a emissão inteira com erro de schema na SEFAZ.
    const chaveFutura = digitos(futura?.chave);
    if (chaveFutura.length === 44) (payload as Record<string, unknown>).notas_referenciadas = [{ chave_nfe: chaveFutura }];
    if (futura) (payload as Record<string, unknown>).natureza_operacao = 'Venda originada de encomenda para entrega futura';

    const emissao = token
      ? await this.emitirFocusNfe(token, `NFE-${filial.id}-${serie}-${numeroSeq}`, payload, filial.nfeAmbiente, filial)
      : this.emitirSimulada();

    // Rejeitada: não persiste nem consome número (a SEFAZ/provedor não aceitou).
    // Devolve a rejeição para o usuário corrigir (auditada pelo interceptor).
    if (emissao.status === 'rejeitada') {
      return {
        status: 'rejeitada' as const,
        numero: numeroNota,
        motivo: emissao.motivo,
        provedor: emissao.provedor,
        payloadPreview: token ? undefined : payload,
      };
    }

    const nota = await this.prisma.$transaction(async (tx) => {
      const criada = await tx.notaFiscal.create({
        data: {
          ...this.resumoFiscalPayload(payload),
          empresaId,
          filialId: filial.id,
          expedicaoId,
          pedidoId: exp.pedidoId,
          numero: numeroNota,
          serie,
          chave: emissao.chave,
          status: emissao.status,
          protocolo: emissao.protocolo,
          focusRef: emissao.ref ?? null,
          motivo: emissao.motivo,
          valor: valorComFrete,
          provedor: emissao.provedor,
          ordemCompraCliente: pedido?.ordemCompraCliente,
          emitidaPor: usuario,
        },
      });
      // pendente/simulada: consome o número da sequência DA FILIAL e vincula à expedição.
      await tx.filial.update({
        where: { id: filial.id },
        data: { nfeProximoNumero: numeroSeq + 1 },
      });
      await tx.expedicao.update({ where: { id: expedicaoId }, data: { nf: criada.numero } });
      // Financeiro: lança a conta a receber da venda (saída), ligada à NF.
      // BONIFICAÇÃO não gera cobrança — não lança a receber.
      // VENDA FUTURA já faturada idem: o título nasceu na NF de faturamento.
      if (!bonificacao && !futura) {
        // A mercadoria pode ter saído ANTES da nota (despacho sem NF) e a cobrança
        // já ter sido lançada ali — o título leva o nº da expedição em `documento`.
        // Nesse caso a NF só AMARRA o título que existe; criar outro cobraria o
        // cliente duas vezes pela mesma entrega. O casamento é pelo nº DESTA
        // expedição: um pedido com várias remessas tem um título por remessa, e
        // esta nota não pode puxar o título de outra.
        const semNota = await this.titulosDoDespachoSemNf(tx, empresaId, exp.pedidoId, exp.numero);
        if (semNota.length) {
          await tx.contaReceber.updateMany({
            where: { id: { in: semNota.map((t) => t.id) } },
            // A empresa emissora do título é a da NOTA (base do imposto na comissão).
            data: { notaFiscalId: criada.id, filialId: criada.filialId },
          });
        } else {
          // Um título por PARCELA (duplicata) — o "A receber" reflete as parcelas, não o total.
          for (const t of this.titulosReceber(cobranca.duplicatas, Number(valorComFrete), cobranca.primeiroVenc)) {
            await tx.contaReceber.create({
              data: { empresaId, filialId: criada.filialId, clienteId: cliente.id, pedidoId: exp.pedidoId, notaFiscalId: criada.id, valor: t.valor, vencimento: t.vencimento, status: 'a_vencer' },
            });
          }
        }
      }
      // Faturamento PARCIAL: gera o pedido-filho (PVxxx-N) com o faturado e abate do pai.
      if (pedido && snap && snap.length) {
        const fat = exp.itens as unknown as Array<{ pedidoItemId?: number | null; produtoId: number | null; descricao: string; cor?: string | null; quantidade: number; valorUnit: number; grade?: Record<string, number> | null }>;
        await this.desmembrarPedidoParcial(tx, pedido, fat, criada.id);
      }
      return criada;
    }, { maxWait: 15_000, timeout: 30_000 });

    // No modo simulado, devolve o payload para conferência da contabilidade.
    return token ? nota : { ...nota, payloadPreview: payload };
  }

  /**
   * NF de SIMPLES FATURAMENTO (venda para entrega futura) — a "NF cheia" que gera
   * a COBRANÇA do pedido (justifica o sinal e lança o residual a receber).
   * NÃO movimenta mercadoria: CFOP 5922/6922, finalidade normal. As entregas saem
   * depois com NF(s) de Remessa (CFOP 5116/6116) referenciando esta nota.
   */
  async emitirFaturamento(pedidoId: number, empresaId: number, usuario: string, opts?: { sinalRecebido?: number; volumes?: number; valorFrete?: number }) {
    const pedido = await this.prisma.pedido.findUnique({ where: { id: pedidoId }, include: { itens: true, cliente: true } });
    if (!pedido || pedido.empresaId !== empresaId) throw new NotFoundException(`Pedido ${pedidoId} não encontrado.`);
    if (!pedido.itens.length) throw new BadRequestException('Pedido sem itens para faturar.');
    const ja = await this.prisma.notaFiscal.findFirst({ where: { empresaId, tipo: 'faturamento', pedidoId, status: { in: ['pendente', 'autorizada', 'simulada'] } } });
    if (ja) throw new ConflictException(`Este pedido já tem a NF de faturamento ${ja.numero}.`);

    const filial = pedido.filialId
      ? await this.prisma.filial.findUnique({ where: { id: pedido.filialId } })
      : await this.prisma.filial.findFirst({ where: { empresaId, matriz: true }, orderBy: { id: 'asc' } });
    if (!filial) throw new NotFoundException('Nenhum CNPJ emissor configurado (matriz).');
    const token = this.tokenDaFilial(filial);
    // Destinatário: quando o pedido é para uma UNIDADE do cliente, o endereço/CNPJ/IE
    // saem da unidade (a matriz pode não ter endereço cadastrado) — espelha o PDF do pedido.
    let cliente = pedido.cliente;
    if (pedido.clienteUnidadeId) {
      const uni = await this.prisma.clienteUnidade.findUnique({ where: { id: pedido.clienteUnidadeId } });
      if (uni) {
        const usaEndUni = !!(uni.logradouro || uni.bairro || uni.cep);
        cliente = {
          ...cliente,
          nome: uni.nome || cliente.nome,
          cnpjCpf: uni.cnpjCpf || cliente.cnpjCpf,
          inscricaoEstadual: uni.inscricaoEstadual ?? cliente.inscricaoEstadual,
          indicadorIE: uni.indicadorIE ?? cliente.indicadorIE,
          ...(usaEndUni
            ? { logradouro: uni.logradouro, numeroEndereco: uni.numeroEndereco, bairro: uni.bairro, municipio: uni.municipio, uf: uni.uf, cep: uni.cep }
            : {}),
        } as typeof cliente;
      }
    }
    // Endereço do destinatário é obrigatório na NF — valida ANTES de mandar à SEFAZ (erro claro).
    const faltaEnd = [
      !(cliente.logradouro || '').trim() && 'logradouro',
      !(cliente.numeroEndereco || '').trim() && 'número',
      !(cliente.bairro || '').trim() && 'bairro',
      !(cliente.municipio || '').trim() && 'município',
      !(cliente.uf || '').trim() && 'UF',
      !digitos(cliente.cep || '') && 'CEP',
    ].filter(Boolean);
    if (faltaEnd.length) {
      throw new BadRequestException(`Endereço do destinatário incompleto (falta: ${faltaEnd.join(', ')}). Cadastre o endereço ${pedido.clienteUnidadeId ? 'da unidade de entrega' : 'do cliente'} "${cliente.nome}" antes de faturar.`);
    }

    const vFrete = Number(opts?.valorFrete != null ? opts.valorFrete : (pedido.valorFrete ?? 0)); // frete cobrado do cliente (R$)
    // O total da NF TEM que bater com a soma dos itens, senão a SEFAZ rejeita ("Total da NF
    // difere do somatório"). Trava divergência grande (dado inconsistente) com mensagem clara.
    const somaItens = Number(pedido.itens.reduce((s, it) => s + Number((Number(it.valorUnit) * it.quantidade).toFixed(2)), 0).toFixed(2));
    if (Math.abs(Number(pedido.valorTotal) - somaItens) > 0.5) {
      throw new BadRequestException(`O total do pedido ${pedido.numero} (R$ ${Number(pedido.valorTotal).toFixed(2)}) não confere com a soma dos itens (R$ ${somaItens.toFixed(2)}). Ajuste os itens (ou o valor total) do pedido antes de faturar.`);
    }
    const valor = new Prisma.Decimal(somaItens).plus(vFrete); // total da NF = itens + frete (consistente com o payload)
    const itensNf = pedido.itens.map((it) => ({ descricao: this.descComCor(it.descricao, it.cor), quantidade: it.quantidade, valorUnit: it.valorUnit, produtoId: it.produtoId }));
    const totalPecas = pedido.itens.reduce((s, it) => s + it.quantidade, 0);

    // Título = RESIDUAL (valor total c/ frete − sinal já recebido fora da NF).
    const sinal = Math.max(0, Math.min(Number(valor), Number(opts?.sinalRecebido || 0)));
    const residual = Number((Number(valor) - sinal).toFixed(2));
    const cobranca = this.duplicatasDePedido(pedido.formaPagamento, residual > 0 ? residual : Number(valor));
    if (residual > 0) this.exigirParcelamento(pedido.numero, pedido.formaPagamento, cobranca.duplicatas);

    const serie = filial.nfeSerie;
    const numeroSeq = filial.nfeProximoNumero;
    const numeroNota = `${serie}/${String(numeroSeq).padStart(6, '0')}`;
    const infoAdic = [
      `Simples faturamento - venda para entrega futura. Pedido ${pedido.numero}.`,
      sinal > 0 ? `Sinal ja recebido: R$ ${sinal.toFixed(2)}. Residual a cobrar: R$ ${residual.toFixed(2)}.` : '',
      'Mercadoria sera entregue com NF(s) de remessa (CFOP 5116/6116) referenciando esta nota.',
      // A nota de faturamento é a que COBRA: tem de dizer as parcelas e onde pagar
      // (a 2906 saiu sem isso e precisou de carta de correção p/ a antecipação).
      residual > 0 && pedido.formaPagamento ? `Forma de pagamento: ${pedido.formaPagamento}.` : '',
      residual > 0 && cobranca.venctoTxt ? `${cobranca.venctoTxt}.` : '',
      residual > 0 ? (this.dadosPagamentoTxt(filial) ?? '') : '',
    ].filter(Boolean).join(' ');

    const payload = await this.montarPayload(filial, cliente, { pecas: totalPecas, volumes: opts?.volumes }, itensNf, serie, numeroSeq, valor, infoAdic, {
      cfopOverride: '5922',
      duplicatas: cobranca.duplicatas,
      volumes: opts?.volumes,
      ...(vFrete > 0 ? { valorFrete: vFrete, frete: 0 } : {}),
    });
    (payload as Record<string, unknown>).natureza_operacao = 'Venda para entrega futura (simples faturamento)';
    (payload as Record<string, unknown>).finalidade_emissao = 1;

    const emissao = token
      ? await this.emitirFocusNfe(token, `NFEFAT-${filial.id}-${serie}-${numeroSeq}`, payload, filial.nfeAmbiente, filial)
      : this.emitirSimulada();
    if (emissao.status === 'rejeitada') {
      return { status: 'rejeitada' as const, numero: numeroNota, motivo: emissao.motivo, provedor: emissao.provedor, payloadPreview: token ? undefined : payload };
    }

    const nota = await this.prisma.$transaction(async (tx) => {
      const criada = await tx.notaFiscal.create({
        data: {
          ...this.resumoFiscalPayload(payload),
          empresaId, filialId: filial.id, pedidoId, tipo: 'faturamento',
          numero: numeroNota, serie, chave: emissao.chave, status: emissao.status, protocolo: emissao.protocolo, focusRef: emissao.ref ?? null,
          motivo: emissao.motivo, valor, provedor: emissao.provedor, emitidaPor: usuario, ordemCompraCliente: pedido.ordemCompraCliente,
        },
      });
      await tx.filial.update({ where: { id: filial.id }, data: { nfeProximoNumero: numeroSeq + 1 } });
      // Conta a receber do RESIDUAL (o sinal já entrou fora desta NF) — um título por parcela.
      if (residual > 0) {
        for (const t of this.titulosReceber(cobranca.duplicatas, residual, cobranca.primeiroVenc)) {
          await tx.contaReceber.create({ data: { empresaId, filialId: criada.filialId, clienteId: cliente.id, pedidoId, notaFiscalId: criada.id, valor: t.valor, vencimento: t.vencimento, status: 'a_vencer' } });
        }
      }
      return criada;
    }, { maxWait: 15_000, timeout: 30_000 });
    return token ? { ...nota, sinal, residual } : { ...nota, sinal, residual, payloadPreview: payload };
  }

  /**
   * NF de REMESSA (entrega futura) — acompanha uma entrega PARCIAL, referenciando
   * a NF de faturamento do pedido. CFOP 5116/6116, SEM cobrança (o financeiro já
   * está no faturamento). Uma por expedição parcial.
   */
  async emitirRemessaFutura(expedicaoId: number, empresaId: number, usuario: string, transporte?: { volumes?: number; especie?: string; pesoLiquido?: number; pesoBruto?: number }) {
    const exp = await this.prisma.expedicao.findUnique({ where: { id: expedicaoId } });
    if (!exp) throw new NotFoundException(`Expedição ${expedicaoId} não encontrada.`);
    const cliente = await this.prisma.cliente.findUnique({ where: { id: exp.clienteId } });
    if (!cliente || cliente.empresaId !== empresaId) throw new NotFoundException(`Expedição ${expedicaoId} não encontrada.`);
    if (!exp.pedidoId) throw new BadRequestException('Expedição sem pedido — a remessa de entrega futura precisa do pedido faturado.');

    const jaEmitida = await this.prisma.notaFiscal.findFirst({ where: { expedicaoId, status: { in: ['pendente', 'autorizada', 'simulada'] } } });
    if (jaEmitida) throw new ConflictException(`Expedição já possui a nota ${jaEmitida.numero}.`);

    // Exige a NF de faturamento do pedido (a remessa referencia ela).
    const faturamento = await this.prisma.notaFiscal.findFirst({ where: { empresaId, tipo: 'faturamento', pedidoId: exp.pedidoId, status: { in: ['autorizada', 'simulada'] } }, orderBy: { id: 'desc' } });
    if (!faturamento) throw new BadRequestException('Emita a NF de FATURAMENTO do pedido antes da remessa de entrega futura.');

    const pedido = await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true } });
    // Mesma regra da NF de venda: sem retrato, vale o conferido — não o pedido inteiro.
    const resolvido = await garantirItensDaExpedicao(this.prisma, exp, pedido, usuario, 'pela conferência, ao emitir a remessa de entrega futura');
    if (resolvido.pendencias.length) throw new BadRequestException(mensagemPendencias(exp.numero, resolvido.pendencias));
    let destinatario = cliente;
    if (pedido?.clienteUnidadeId) {
      const uni = await this.prisma.clienteUnidade.findUnique({ where: { id: pedido.clienteUnidadeId } });
      if (uni && uni.clienteId === cliente.id && uni.cnpjCpf) {
        destinatario = { ...cliente, nome: uni.nome || cliente.nome, cnpjCpf: uni.cnpjCpf, inscricaoEstadual: uni.inscricaoEstadual ?? cliente.inscricaoEstadual, indicadorIE: uni.indicadorIE ?? cliente.indicadorIE, logradouro: uni.logradouro ?? cliente.logradouro, numeroEndereco: uni.numeroEndereco ?? cliente.numeroEndereco, bairro: uni.bairro ?? cliente.bairro, municipio: uni.municipio ?? cliente.municipio, codMunicipio: uni.codMunicipio ?? cliente.codMunicipio, uf: uni.uf ?? cliente.uf, cep: uni.cep ?? cliente.cep, email: uni.email ?? cliente.email };
      }
    }

    // Só o que foi expedido nesta parcial (snapshot em exp.itens).
    const snap = (resolvido.gravou ? resolvido.itens : exp.itens) as Array<{ produtoId: number | null; descricao: string; cor?: string | null; quantidade: number; valorUnit: number; grade?: Record<string, number> | null }> | null;
    const itens = (snap && snap.length ? snap : (pedido?.itens ?? []).map((i) => ({ produtoId: i.produtoId, descricao: i.descricao, cor: i.cor, quantidade: i.quantidade, valorUnit: Number(i.valorUnit), grade: (i.grade as Record<string, number> | null) ?? null })))
      .map((s) => ({ produtoId: s.produtoId ?? null, descricao: this.descComCor(s.descricao, s.cor ?? null), quantidade: s.quantidade, valorUnit: new Prisma.Decimal(s.valorUnit), grade: s.grade ?? null }));
    if (!itens.length) throw new BadRequestException('Nada expedido nesta parcial para emitir a remessa.');
    const valor = itens.reduce((acc, it) => acc.plus(it.valorUnit.mul(it.quantidade)), new Prisma.Decimal(0));

    let filial = pedido?.filialId ? await this.prisma.filial.findUnique({ where: { id: pedido.filialId } }) : null;
    if (!filial) filial = await this.prisma.filial.findFirst({ where: { empresaId, matriz: true }, orderBy: { id: 'asc' } });
    if (!filial) throw new NotFoundException('Nenhum CNPJ emissor configurado.');
    const token = this.tokenDaFilial(filial);
    if (token) {
      const faltas = this.validarFiscal(filial, destinatario, itens.length);
      if (faltas.length) throw new BadRequestException('Dados fiscais incompletos: ' + faltas.join('; ') + '.');
    }

    const serie = filial.nfeSerie;
    const numeroSeq = filial.nfeProximoNumero;
    const numeroNota = `${serie}/${String(numeroSeq).padStart(6, '0')}`;
    const infoAdic = `Remessa - venda para entrega futura. Ref. NF de faturamento ${faturamento.numero}${faturamento.chave ? ' (chave ' + faturamento.chave + ')' : ''}. Pedido ${pedido?.numero ?? ''}. Sem cobranca (financeiro na NF de faturamento).`;

    const payload = await this.montarPayload(filial, destinatario, { pecas: itens.reduce((s, i) => s + i.quantidade, 0), volumes: transporte?.volumes }, itens, serie, numeroSeq, valor, infoAdic, {
      cfopOverride: '5116', semImpostos: true,
      volumes: transporte?.volumes, especie: transporte?.especie, pesoLiquido: transporte?.pesoLiquido, pesoBruto: transporte?.pesoBruto,
    });
    (payload as Record<string, unknown>).natureza_operacao = 'Remessa - venda para entrega futura';
    // Mesma regra da NF de entrega: refNFe são 44 dígitos, sem o prefixo "NFe".
    const chaveFat = digitos(faturamento.chave);
    if (chaveFat.length === 44) (payload as Record<string, unknown>).notas_referenciadas = [{ chave_nfe: chaveFat }];

    const emissao = token
      ? await this.emitirFocusNfe(token, `NFEREMF-${filial.id}-${serie}-${numeroSeq}`, payload, filial.nfeAmbiente, filial)
      : this.emitirSimulada();
    if (emissao.status === 'rejeitada') {
      return { status: 'rejeitada' as const, numero: numeroNota, motivo: emissao.motivo, provedor: emissao.provedor, payloadPreview: token ? undefined : payload };
    }

    const nota = await this.prisma.$transaction(async (tx) => {
      const criada = await tx.notaFiscal.create({
        data: {
          ...this.resumoFiscalPayload(payload),
          empresaId, filialId: filial.id, expedicaoId, pedidoId: exp.pedidoId, tipo: 'remessa_futura', notaRefId: faturamento.id,
          numero: numeroNota, serie, chave: emissao.chave, status: emissao.status, protocolo: emissao.protocolo, focusRef: emissao.ref ?? null,
          motivo: emissao.motivo, valor, provedor: emissao.provedor, emitidaPor: usuario,
        },
      });
      await tx.filial.update({ where: { id: filial.id }, data: { nfeProximoNumero: numeroSeq + 1 } });
      await tx.expedicao.update({ where: { id: expedicaoId }, data: { nf: criada.numero } });
      return criada; // SEM conta a receber — a cobrança está no faturamento.
    }, { maxWait: 15_000, timeout: 30_000 });
    return token ? nota : { ...nota, payloadPreview: payload };
  }

  /**
   * NF-e AVULSA — emite sem expedição/pedido: escolhe o cliente e os itens
   * direto. Mesma numeração e validação fiscal da emissão normal.
   */
  async emitirAvulsa(
    dto: { clienteId?: number; destinatario?: { nome?: string; cnpjCpf?: string; inscricaoEstadual?: string; indicadorIE?: number; logradouro?: string; numeroEndereco?: string; bairro?: string; municipio?: string; codMunicipio?: string; uf?: string; cep?: string; email?: string }; filialId?: number; pedidoId?: number; itens: Array<{ produtoId?: number; descricao?: string; ncm?: string; quantidade: number; valorUnit: number }>; naturezaOperacao?: string; ordemCompraCliente?: string; volumes?: number; valorFrete?: number; modalidadeFrete?: number; diasVencimento?: number; observacoes?: string; bonificacao?: boolean },
    empresaId: number,
    usuario: string,
  ) {
    // Destinatário: cliente cadastrado OU avulso (informado na hora, sem cadastrar).
    let cliente: Cliente;
    if (dto.clienteId) {
      const c = await this.prisma.cliente.findUnique({ where: { id: dto.clienteId } });
      if (!c || c.empresaId !== empresaId) throw new NotFoundException(`Cliente ${dto.clienteId} não encontrado.`);
      cliente = c;
    } else if (dto.destinatario && String(dto.destinatario.nome ?? '').trim()) {
      cliente = { id: 0, empresaId, ...dto.destinatario } as unknown as Cliente;
    } else {
      throw new BadRequestException('Informe o cliente cadastrado ou os dados do destinatário avulso (nome obrigatório).');
    }

    // Emitente = filial informada (validada) ou a matriz.
    let filial = dto.filialId
      ? await this.prisma.filial.findUnique({ where: { id: dto.filialId } })
      : null;
    if (filial && filial.empresaId !== empresaId) filial = null;
    if (!filial) filial = await this.prisma.filial.findFirst({ where: { empresaId, matriz: true }, orderBy: { id: 'asc' } });
    if (!filial) throw new NotFoundException('Nenhum CNPJ emissor configurado. Cadastre a matriz em Filiais (Config. Fiscal).');

    // Resolve itens (valida produto, herda descrição/dados fiscais) e soma o total.
    const itens: Array<{ descricao: string; quantidade: number; valorUnit: Prisma.Decimal; produtoId: number | null; ncm?: string | null }> = [];
    let valor = new Prisma.Decimal(0);
    let totalQtd = 0;
    /** Para a trava de quantidade: a unidade comercial de cada item. */
    const paraConferir: Array<{ descricao: string; quantidade: number; unidade?: string | null }> = [];
    for (const it of dto.itens) {
      let descricao = it.descricao;
      let unidade: string | null = 'UN';
      if (it.produtoId) {
        const produto = await this.prisma.produto.findUnique({ where: { id: it.produtoId } });
        if (!produto || produto.empresaId !== empresaId) throw new NotFoundException(`Produto ${it.produtoId} não encontrado.`);
        descricao = descricao ?? produto.descricao;
        unidade = produto.unidadeComercial ?? 'UN';
      }
      if (!descricao) throw new BadRequestException('Cada item precisa de descrição ou de um produtoId válido.');
      const valorUnit = new Prisma.Decimal(it.valorUnit);
      valor = valor.plus(valorUnit.mul(it.quantidade));
      totalQtd += Number(it.quantidade);
      const ncm = (it.ncm ?? '').replace(/\D/g, '');
      paraConferir.push({ descricao, quantidade: Number(it.quantidade), unidade });
      itens.push({ produtoId: it.produtoId ?? null, descricao, quantidade: it.quantidade, valorUnit, ncm: ncm || null });
    }

    /**
     * TRAVA: 0,001 peça não existe.
     *
     * A rodinha do mouse sobre o campo de quantidade transformava uma nota de
     * R$ 121,50 numa de R$ 0,12 sem ninguém perceber (16/11/2026). A nota ia
     * autorizada para a SEFAZ com o valor errado — e NF autorizada só se
     * resolve com cancelamento. Ver `quantidade-item.ts`.
     */
    const problemas = conferirQuantidades(paraConferir);
    if (problemas.length) {
      throw new BadRequestException('Quantidade inválida — a nota NÃO foi emitida: ' + problemas.join(' | '));
    }

    // Frete cobrado do cliente: entra no TOTAL da nota e, por consequência, na duplicata.
    // Bonificação não cobra frete (a nota inteira é sem cobrança).
    const vFreteAv = dto.bonificacao ? 0 : Number(dto.valorFrete ?? 0);
    if (vFreteAv < 0) throw new BadRequestException('O frete não pode ser negativo.');
    valor = valor.plus(vFreteAv);
    // Modalidade: a informada; senão CIF (0) quando há frete cobrado, senão sem frete (9).
    const modFreteAv = dto.modalidadeFrete != null ? dto.modalidadeFrete : (vFreteAv > 0 ? 0 : 9);

    const token = this.tokenDaFilial(filial);
    if (token) {
      const faltas = this.validarFiscal(filial, cliente, itens.length);
      if (faltas.length) {
        throw new BadRequestException('Dados fiscais incompletos para emissão real: ' + faltas.join('; ') + '.');
      }
    }

    const serie = filial.nfeSerie;
    const numeroSeq = filial.nfeProximoNumero;
    const numeroNota = `${serie}/${String(numeroSeq).padStart(6, '0')}`;

    // Pedido vinculado (opcional): valida, avança a etapa e traz a grade por produto.
    let pedidoVinc: { id: number; etapa: string; pedidoPaiId: number | null } | null = null;
    const gradePorProduto = new Map<number, Record<string, number>>();
    if (dto.pedidoId) {
      const ped = await this.prisma.pedido.findUnique({ where: { id: dto.pedidoId }, include: { itens: true } });
      if (!ped || ped.empresaId !== empresaId) throw new NotFoundException(`Pedido ${dto.pedidoId} não encontrado.`);
      pedidoVinc = { id: ped.id, etapa: ped.etapa, pedidoPaiId: ped.pedidoPaiId };
      for (const it of ped.itens) {
        const g = it.grade as Record<string, number> | null;
        if (it.produtoId && g && Object.keys(g).length) gradePorProduto.set(it.produtoId, g);
      }
    }

    // Cobrança: vencimento em N dias a partir do faturamento (fatura + 1 duplicata).
    const diasV = dto.diasVencimento && dto.diasVencimento > 0 ? dto.diasVencimento : 0;
    const vencimentoData = new Date();
    vencimentoData.setHours(0, 0, 0, 0);
    vencimentoData.setDate(vencimentoData.getDate() + diasV);
    // Venda futura já faturada no pedido vinculado: esta nota não cobra de novo.
    const futuraAv = dto.bonificacao ? null : await this.faturamentoDeVendaFutura(pedidoVinc?.id, pedidoVinc?.pedidoPaiId);
    let duplicatas: Array<{ numero: string; data_vencimento: string; valor: number }> | undefined;
    let venctoTxt: string | undefined;
    if (diasV > 0 && !futuraAv) {
      const iso = vencimentoData.toISOString().slice(0, 10);
      duplicatas = [{ numero: '001', data_vencimento: iso, valor: Number(valor.toFixed(2)) }];
      venctoTxt = this.parcelamentoTxt(duplicatas);
    }
    const infoAdic = [
      (dto.observacoes || '').trim() || null,
      dto.ordemCompraCliente ? `Pedido de compra do cliente: ${dto.ordemCompraCliente}` : null,
      venctoTxt,
      futuraAv ? `Entrega referente a NF de venda futura ${futuraAv.numero} — mercadoria ja faturada, sem nova cobranca` : null,
      futuraAv ? null : this.dadosPagamentoTxt(filial),
    ].filter(Boolean).join(' | ') || undefined;

    // Grade na descrição do item (por produto do pedido vinculado).
    const itensNf = this.explodirPorTamanho(itens.map((it) => ({ ...it, grade: it.produtoId ? gradePorProduto.get(it.produtoId) : undefined })));
    const volumes = dto.volumes && dto.volumes > 0 ? Math.round(dto.volumes) : Math.max(1, Math.round(totalQtd));
    // Bonificação: CFOP 5910/6910, ICMS não incidência (CST 41) + cBenef; SEM cobrança.
    const payload = await this.montarPayload(filial, cliente, { pecas: Math.max(1, Math.round(totalQtd)) }, itensNf, serie, numeroSeq, valor, infoAdic, {
      volumes,
      duplicatas: dto.bonificacao ? undefined : duplicatas,
      bonificacao: dto.bonificacao,
      valorFrete: vFreteAv,
      frete: modFreteAv,
    });
    if (dto.naturezaOperacao) (payload as Record<string, unknown>).natureza_operacao = dto.naturezaOperacao;

    const emissao = token
      ? await this.emitirFocusNfe(token, `NFEAV-${filial.id}-${serie}-${numeroSeq}`, payload, filial.nfeAmbiente, filial)
      : this.emitirSimulada();

    if (emissao.status === 'rejeitada') {
      return {
        status: 'rejeitada' as const,
        numero: numeroNota,
        motivo: emissao.motivo,
        provedor: emissao.provedor,
        payloadPreview: token ? undefined : payload,
      };
    }

    const nota = await this.prisma.$transaction(async (tx) => {
      const criada = await tx.notaFiscal.create({
        data: {
          ...this.resumoFiscalPayload(payload),
          empresaId,
          filialId: filial.id,
          pedidoId: pedidoVinc?.id,
          numero: numeroNota,
          serie,
          chave: emissao.chave,
          status: emissao.status,
          protocolo: emissao.protocolo,
          focusRef: emissao.ref ?? null,
          motivo: emissao.motivo,
          valor,
          provedor: emissao.provedor,
          ordemCompraCliente: dto.ordemCompraCliente,
          emitidaPor: usuario,
        },
      });
      await tx.filial.update({ where: { id: filial.id }, data: { nfeProximoNumero: numeroSeq + 1 } });
      // Financeiro: lança a conta a receber da venda (saída), ligada à NF.
      // Só quando há cliente cadastrado — destinatário avulso não gera título a receber.
      // Bonificação/doação NÃO gera cobrança. Venda futura já faturada tampouco.
      if (dto.clienteId && !dto.bonificacao && !futuraAv) {
        for (const t of this.titulosReceber(duplicatas, Number(valor), vencimentoData)) {
          await tx.contaReceber.create({
            data: { empresaId, filialId: criada.filialId, clienteId: dto.clienteId, pedidoId: pedidoVinc?.id, notaFiscalId: criada.id, valor: t.valor, vencimento: t.vencimento, status: 'a_vencer' },
          });
        }
      }
      // Setores: se veio de um pedido em orçamento, avança para aprovado (faturado).
      if (pedidoVinc && pedidoVinc.etapa === 'orcamento') {
        await tx.pedido.update({ where: { id: pedidoVinc.id }, data: { etapa: 'aprovado', status: 'Faturado' } });
      }
      return criada;
    }, { maxWait: 15_000, timeout: 30_000 });

    return token ? nota : { ...nota, payloadPreview: payload };
  }

  /**
   * Consulta na Focus o resultado da SEFAZ e ATUALIZA a nota (a emissão é
   * assíncrona: `emitir` devolve "pendente"; a autorização chega depois).
   */
  async consultar(id: number, empresaId: number) {
    const nota = await this.prisma.notaFiscal.findUnique({ where: { id } });
    if (!nota || nota.empresaId !== empresaId) throw new NotFoundException(`Nota ${id} não encontrada.`);
    if (nota.provedor !== 'focusnfe') {
      return { ...nota, aviso: 'Nota simulada — nada a consultar no provedor.' };
    }
    const filial = nota.filialId
      ? await this.prisma.filial.findUnique({ where: { id: nota.filialId } })
      : null;
    const token = this.tokenDaFilial(filial);
    if (!token) throw new BadRequestException('Provedor Focus não configurado (sem token).');

    const ref = this.refDaNota(nota);
    const r = await this.consultarFocus(token, ref, filial?.nfeAmbiente);

    const mapa: Record<string, NFeStatus> = {
      autorizado: 'autorizada',
      cancelado: 'cancelada',
      erro_autorizacao: 'rejeitada',
      denegado: 'rejeitada',
      processando_autorizacao: 'pendente',
    };
    const doProvedor = mapa[r.status] ?? nota.status;
    // CANCELAMENTO É TERMINAL. A Focus leva um tempo para refletir o evento e
    // segue respondendo "autorizado" logo depois do cancelamento — sem esta trava
    // a consulta DESCANCELA a nota aqui dentro, e uma nota cancelada volta a
    // aparecer como válida (alguém cobra o cliente por ela).
    const novoStatus = nota.status === 'cancelada' && doProvedor !== 'cancelada' ? 'cancelada' : doProvedor;

    const atualizada = await this.prisma.notaFiscal.update({
      where: { id },
      data: {
        status: novoStatus,
        chave: r.chave ?? nota.chave,
        protocolo: r.protocolo ?? nota.protocolo,
        motivo: r.motivo ?? nota.motivo,
      },
    });

    // Ao autorizar, puxa o CFOP e os TOTAIS fiscais reais do XML — best-effort, não trava a consulta.
    if (novoStatus === 'autorizada') {
      const fis = await this.lerFiscalDoXml(id, empresaId);
      if (fis && fis.cfop) {
        try {
          return await this.prisma.notaFiscal.update({ where: { id }, data: { cfop: fis.cfop, ...fis.totais } });
        } catch { /* mantém os dados do payload se a atualização falhar */ }
      }
    }
    return atualizada;
  }

  /** Nota + token do provedor (valida empresa). Uso interno de cancelar/CC-e. */
  private async notaComToken(id: number, empresaId: number) {
    const nota = await this.prisma.notaFiscal.findUnique({ where: { id } });
    if (!nota || nota.empresaId !== empresaId) throw new NotFoundException(`Nota ${id} não encontrada.`);
    const filial = nota.filialId ? await this.prisma.filial.findUnique({ where: { id: nota.filialId } }) : null;
    const token = this.tokenDaFilial(filial);
    return { nota, token };
  }

  /**
   * CANCELAMENTO na SEFAZ (só notas AUTORIZADAS). Exige justificativa (15+
   * caracteres) e respeita o prazo legal da SEFAZ (24h sem multa em SP).
   */
  async cancelar(id: number, empresaId: number, justificativa: string, usuario: string) {
    const { nota, token } = await this.notaComToken(id, empresaId);
    if (nota.status === 'cancelada') throw new ConflictException('Nota já está cancelada.');
    if (nota.provedor === 'simulado') {
      const upd = await this.prisma.notaFiscal.update({ where: { id }, data: { status: 'cancelada', motivo: `Cancelada (simulada) por ${usuario}: ${justificativa}` } });
      const casc = await this.cascataCancelamento(nota);
      return { ...upd, cascata: casc };
    }
    if (nota.status !== 'autorizada') {
      throw new ConflictException('Só é possível cancelar na SEFAZ uma nota AUTORIZADA. Para nota rejeitada/pendente, use Excluir.');
    }
    if (!token) throw new BadRequestException('Provedor Focus não configurado (sem token).');
    const ambCanc = nota.filialId ? (await this.prisma.filial.findUnique({ where: { id: nota.filialId }, select: { nfeAmbiente: true } }))?.nfeAmbiente : null;
    const r = await this.cancelarFocus(token, this.refDaNota(nota), justificativa, ambCanc);
    if (!r.ok) throw new BadRequestException(`Falha ao cancelar na SEFAZ: ${r.motivo}`);
    const upd = await this.prisma.notaFiscal.update({
      where: { id },
      data: { status: 'cancelada', motivo: `Cancelada por ${usuario}: ${justificativa}` },
    });
    const casc = await this.cascataCancelamento(nota);
    return { ...upd, cascata: casc };
  }

  /**
   * DESMEMBRAMENTO no faturamento PARCIAL: quando a NF cobre só PARTE do pedido,
   * cria um pedido-FILHO (PVxxx-N) com o que foi faturado, vincula a NF/contas ao
   * filho e ABATE do pedido-pai as quantidades faturadas (o pai fica só com o
   * residual, ex.: pedido de 100 vira 50 depois de faturar 50). Retorna o filho,
   * ou null quando a NF cobre o pedido inteiro (aí segue o fluxo normal, sem filho).
   */
  private async desmembrarPedidoParcial(
    tx: Prisma.TransactionClient,
    pedido: Pedido & { itens: PedidoItem[] },
    faturado: Array<{ pedidoItemId?: number | null; produtoId: number | null; descricao: string; cor?: string | null; quantidade: number; valorUnit: number; grade?: Record<string, number> | null }>,
    notaId: number,
  ): Promise<{ filhoId: number; filhoNumero: string } | null> {
    const itens = pedido.itens;
    if (!itens.length || !faturado.length) return null;
    const byId = new Map(itens.map((i) => [i.id, i]));
    // Agrupa o faturado por item do pai (casa por pedidoItemId; fallback produto+cor+preço).
    type Fat = { item: PedidoItem; qtd: number; grade: Record<string, number> | null; descricao: string; produtoId: number | null; cor: string | null; valorUnit: number };
    const fatPorItem = new Map<number, Fat>();
    for (const f of faturado) {
      let item = f.pedidoItemId ? byId.get(f.pedidoItemId) : undefined;
      if (!item) item = itens.find((i) => i.produtoId === f.produtoId && (i.cor ?? null) === (f.cor ?? null) && Number(i.valorUnit) === Number(f.valorUnit));
      if (!item) continue; // item faturado que não existe no pedido (avulso) — não abate
      const cur = fatPorItem.get(item.id) ?? { item, qtd: 0, grade: null, descricao: f.descricao, produtoId: f.produtoId, cor: f.cor ?? null, valorUnit: f.valorUnit };
      cur.qtd += Number(f.quantidade) || 0;
      if (f.grade) { const g = { ...(cur.grade ?? {}) }; for (const [t, q] of Object.entries(f.grade)) g[t] = Number(g[t] ?? 0) + Number(q); cur.grade = g; }
      fatPorItem.set(item.id, cur);
    }
    if (!fatPorItem.size) return null;
    // Só desmembra se sobra residual no pai (a NF NÃO cobre o pedido inteiro).
    const totalPedido = itens.reduce((s, i) => s + i.quantidade, 0);
    const totalFat = [...fatPorItem.values()].reduce((s, f) => s + f.qtd, 0);
    if (totalFat >= totalPedido) return null;

    // Número do filho: PVxxx-N (N = filhos já existentes + 1).
    const jaFilhos = await tx.pedido.count({ where: { pedidoPaiId: pedido.id } });
    const filhoNumero = `${pedido.numero}-${jaFilhos + 1}`;
    const produtosFat = [...fatPorItem.values()].reduce((s, f) => s + f.qtd * f.valorUnit, 0);

    const filho = await tx.pedido.create({
      data: {
        empresaId: pedido.empresaId,
        numero: filhoNumero,
        pedidoPaiId: pedido.id,
        clienteId: pedido.clienteId,
        clienteUnidadeId: pedido.clienteUnidadeId,
        filialId: pedido.filialId,
        valorTotal: new Prisma.Decimal(produtosFat.toFixed(2)),
        status: `Faturado (parcial de ${pedido.numero})`,
        etapa: 'concluido',
        formaPagamento: pedido.formaPagamento,
        frete: pedido.frete,
        valorFrete: new Prisma.Decimal(0),
        vendedorId: pedido.vendedorId,
        comissaoRepresentante: pedido.comissaoRepresentante,
        comissaoPercent: pedido.comissaoPercent,
        comissaoComImposto: pedido.comissaoComImposto,
        ordemCompraCliente: pedido.ordemCompraCliente,
        obs: pedido.obs,
        obsComercial: pedido.obsComercial,
        bonificacao: pedido.bonificacao,
        criadoPor: 'desmembramento',
        itens: {
          create: [...fatPorItem.values()].map((f) => ({
            produtoId: f.produtoId,
            descricao: f.descricao,
            cor: f.cor,
            quantidade: f.qtd,
            quantidadeExpedida: f.qtd,
            valorUnit: new Prisma.Decimal(f.valorUnit),
            grade: f.grade ? (f.grade as unknown as Prisma.InputJsonValue) : undefined,
            gradeExpedida: f.grade ? (f.grade as unknown as Prisma.InputJsonValue) : undefined,
          })),
        },
      },
    });

    // Abate do PAI as quantidades faturadas (o faturado sai do pai e vira o filho).
    for (const f of fatPorItem.values()) {
      const it = f.item;
      const data: Prisma.PedidoItemUpdateInput = {
        quantidade: Math.max(0, it.quantidade - f.qtd),
        quantidadeExpedida: Math.max(0, (it.quantidadeExpedida ?? 0) - f.qtd),
      };
      if (f.grade) {
        const g = { ...((it.grade as Record<string, number> | null) ?? {}) };
        const ge = { ...((it.gradeExpedida as Record<string, number> | null) ?? {}) };
        for (const [t, q] of Object.entries(f.grade)) {
          g[t] = Math.max(0, Number(g[t] ?? 0) - Number(q));
          ge[t] = Math.max(0, Number(ge[t] ?? 0) - Number(q));
        }
        data.grade = g as unknown as Prisma.InputJsonValue;
        data.gradeExpedida = ge as unknown as Prisma.InputJsonValue;
      }
      await tx.pedidoItem.update({ where: { id: it.id }, data });
    }

    // Reavalia o pai: se não sobrou nada, concluído; senão fica "parcial" com o residual.
    // Recalcula o valorTotal do PAI a partir dos itens que sobraram (evita drift do total).
    const restam = await tx.pedidoItem.findMany({ where: { pedidoId: pedido.id }, select: { quantidade: true, valorUnit: true } });
    const totalRestante = restam.reduce((s, i) => s + i.quantidade, 0);
    const valorRestante = restam.reduce((s, i) => s + i.quantidade * Number(i.valorUnit), 0);
    await tx.pedido.update({
      where: { id: pedido.id },
      data: totalRestante <= 0
        ? { etapa: 'concluido', status: 'Concluído (faturado em parciais)', valorTotal: new Prisma.Decimal(valorRestante.toFixed(2)) }
        : { etapa: 'parcial', status: `Parcial — faltam ${totalRestante} pç`, valorTotal: new Prisma.Decimal(valorRestante.toFixed(2)) },
    });

    // Histórico atrelado ao NOVO número: NF e contas a receber passam a apontar o filho.
    await tx.notaFiscal.update({ where: { id: notaId }, data: { pedidoId: filho.id } });
    await tx.contaReceber.updateMany({ where: { notaFiscalId: notaId }, data: { pedidoId: filho.id } });
    return { filhoId: filho.id, filhoNumero };
  }

  /**
   * Cascata do cancelamento da NF: cancela o lançamento financeiro (conta a
   * receber não paga) e reverte o pedido de venda vinculado (se ainda não
   * entrou em produção). Mantém os setores interligados.
   */
  private async cascataCancelamento(nota: NotaFiscal) {
    return this.prisma.$transaction(async (tx) => {
      // 1) Remove contas a receber NÃO pagas originadas nesta NF.
      const rec = await tx.contaReceber.deleteMany({ where: { notaFiscalId: nota.id, pago: 0 } });
      // 2) Reverte o pedido de venda ligado (só se não gerou OP).
      let pedidoRevertido: string | null = null;
      if (nota.pedidoId) {
        const ped = await tx.pedido.findUnique({ where: { id: nota.pedidoId }, include: { ops: true } });
        // 2a) NF de faturamento PARCIAL (pedido-filho): desfaz o desmembramento —
        // restaura as quantidades no pai (pelo snapshot da expedição) e cancela o filho.
        if (ped?.pedidoPaiId) {
          const snap = nota.expedicaoId
            ? (((await tx.expedicao.findUnique({ where: { id: nota.expedicaoId } }))?.itens as Array<{ pedidoItemId?: number; quantidade?: number; grade?: Record<string, number> | null }> | null) ?? [])
            : [];
          for (const s of snap) {
            if (!s.pedidoItemId) continue;
            const it = await tx.pedidoItem.findUnique({ where: { id: s.pedidoItemId } });
            if (!it || it.pedidoId !== ped.pedidoPaiId) continue;
            const data: Prisma.PedidoItemUpdateInput = {
              quantidade: { increment: Number(s.quantidade || 0) },
              quantidadeExpedida: { increment: Number(s.quantidade || 0) },
            };
            if (s.grade) {
              const g = { ...((it.grade as Record<string, number> | null) ?? {}) };
              const ge = { ...((it.gradeExpedida as Record<string, number> | null) ?? {}) };
              for (const [t, q] of Object.entries(s.grade)) { g[t] = Number(g[t] ?? 0) + Number(q); ge[t] = Number(ge[t] ?? 0) + Number(q); }
              data.grade = g as unknown as Prisma.InputJsonValue;
              data.gradeExpedida = ge as unknown as Prisma.InputJsonValue;
            }
            await tx.pedidoItem.update({ where: { id: it.id }, data });
          }
          await tx.pedido.update({ where: { id: ped.id }, data: { etapa: 'cancelado', status: 'Cancelado (NF cancelada)' } });
          // Recalcula o valorTotal do pai com os itens restaurados.
          const itPai = await tx.pedidoItem.findMany({ where: { pedidoId: ped.pedidoPaiId }, select: { quantidade: true, valorUnit: true } });
          const vPai = itPai.reduce((s, i) => s + i.quantidade * Number(i.valorUnit), 0);
          await tx.pedido.update({ where: { id: ped.pedidoPaiId }, data: { etapa: 'parcial', status: 'Expedição parcial', valorTotal: new Prisma.Decimal(vPai.toFixed(2)) } });
          pedidoRevertido = `${ped.numero} (restaurado no pai)`;
        } else if (ped && ped.ops.length === 0 && ['aprovado', 'piloto'].includes(ped.etapa)) {
          await tx.pedido.update({ where: { id: ped.id }, data: { etapa: 'orcamento', status: 'Orçamento (NF cancelada)' } });
          pedidoRevertido = ped.numero;
        }
      }
      return { titulosReceberCancelados: rec.count, pedidoRevertido };
    }, { maxWait: 15_000, timeout: 30_000 });
  }

  /**
   * CARTA DE CORREÇÃO (CC-e) — corrige dados que NÃO alteram valores/impostos,
   * destinatário ou datas. Só para notas autorizadas. Justificativa 15+ chars.
   */
  async cartaCorrecao(id: number, empresaId: number, correcao: string, usuario: string) {
    const { nota, token } = await this.notaComToken(id, empresaId);
    if (nota.status !== 'autorizada') throw new ConflictException('A carta de correção só vale para nota AUTORIZADA.');
    // Higieniza o texto p/ o schema da SEFAZ (xCorrecao): sem quebra de linha/tab,
    // sem travessões/aspas especiais, só U+0020..U+00FF, 15..1000 chars, sem
    // espaço no início/fim.
    correcao = this.sanitizarCorrecao(correcao);
    if (correcao.length < 15) throw new BadRequestException('A correção precisa de ao menos 15 caracteres válidos (após remover quebras de linha e símbolos não aceitos pela SEFAZ).');
    if (correcao.length > 1000) correcao = correcao.slice(0, 1000);
    if (nota.provedor === 'simulado') {
      return { ok: true, mensagem: 'CC-e registrada (simulada).', correcao };
    }
    if (!token) throw new BadRequestException('Provedor Focus não configurado (sem token).');
    const ambCCe = nota.filialId ? (await this.prisma.filial.findUnique({ where: { id: nota.filialId }, select: { nfeAmbiente: true } }))?.nfeAmbiente : null;
    const r = await this.cartaCorrecaoFocus(token, this.refDaNota(nota), correcao, ambCCe);
    if (!r.ok) throw new BadRequestException(`Falha na carta de correção: ${r.motivo}`);
    await this.prisma.notaFiscal.update({
      where: { id },
      data: { motivo: `${nota.motivo ?? ''} | CC-e por ${usuario}: ${correcao}`.slice(0, 900) },
    });
    return { ok: true, mensagem: 'Carta de correção enviada à SEFAZ.', correcao };
  }

  /** Baixa o PDF da Carta de Correção (CC-e) processada na Focus. */
  async cartaCorrecaoPdf(id: number, empresaId: number) {
    const nota = await this.prisma.notaFiscal.findUnique({ where: { id } });
    if (!nota || nota.empresaId !== empresaId) throw new NotFoundException(`Nota ${id} não encontrada.`);
    const filial = nota.filialId ? await this.prisma.filial.findUnique({ where: { id: nota.filialId } }) : null;
    const token = this.tokenDaFilial(filial);
    if (!token) throw new BadRequestException('Provedor Focus não configurado (sem token).');
    const host = this.focusHost(filial?.nfeAmbiente);
    const auth = 'Basic ' + Buffer.from(token + ':').toString('base64');
    const det = (await (await fetch(`https://${host}/v2/nfe/${encodeURIComponent(this.refDaNota(nota))}`, { headers: { Authorization: auth } }).catch(() => null))?.json().catch(() => ({}))) as Record<string, unknown> | undefined;
    const caminho = (det?.['caminho_pdf_carta_correcao'] ?? det?.['caminho_carta_correcao']) as string | undefined;
    if (!caminho) throw new BadRequestException('Carta de correção ainda não disponível (a SEFAZ pode levar alguns segundos). Tente novamente.');
    const res = await fetch(`https://${host}${caminho}`, { headers: { Authorization: auth } });
    if (!res.ok) throw new BadRequestException('Falha ao baixar a carta de correção.');
    return { content: Buffer.from(await res.arrayBuffer()), filename: `CCe-${String(nota.numero).replace('/', '-')}.pdf`, contentType: 'application/pdf' };
  }

  /**
   * REENVIAR — manda de novo à SEFAZ uma nota REJEITADA, com o MESMO número,
   * depois que o cadastro foi corrigido. Evita excluir a nota e refazer a emissão
   * pela expedição (que recria título, pedido-filho e vínculo).
   *
   * O que acontece:
   *  1. confirma na SEFAZ que a nota não vale (rejeitada / nunca recebida) — nota
   *     autorizada, denegada ou ainda na fila NÃO é reenviada;
   *  2. reaplica o cadastro ATUAL do destinatário sobre o envio original
   *     (prepararReenvio) e devolve a lista do que mudou;
   *  3. envia com uma referência nova e atualiza o MESMO registro — título a
   *     receber, expedição e pedido continuam ligados a ele.
   */
  async reenviar(id: number, empresaId: number, usuario: string) {
    const nota = await this.prisma.notaFiscal.findUnique({ where: { id } });
    if (!nota || nota.empresaId !== empresaId) throw new NotFoundException(`Nota ${id} não encontrada.`);
    if (nota.status === 'autorizada') throw new ConflictException(`A nota ${nota.numero} já está AUTORIZADA — não há o que reenviar.`);
    if (nota.status === 'cancelada') throw new ConflictException(`A nota ${nota.numero} está cancelada — não pode ser reenviada.`);
    if (nota.provedor !== 'focusnfe') throw new BadRequestException('Nota simulada — não há envio ao provedor para repetir.');

    const filial = nota.filialId ? await this.prisma.filial.findUnique({ where: { id: nota.filialId } }) : null;
    const token = this.tokenDaFilial(filial);
    if (!filial || !token) throw new BadRequestException('Provedor Focus não configurado (sem token) — não dá para reenviar.');

    // 1) Situação REAL na SEFAZ. Reenviar uma nota que na verdade foi autorizada
    //    abriria uma segunda tentativa com o mesmo número.
    const respostas: RespostaProvedor[] = [];
    for (const amb of this.ambientesParaLeitura(filial.nfeAmbiente)) {
      const r = await this.consultarFocusUm(token, this.refDaNota(nota), amb);
      respostas.push({ http: r.http, status: r.status, codigo: r.codigo, motivo: r.motivo });
      if (r.status) break;
    }
    const d = decidirCancelamentoDeEnvio(respostas);
    if (!d.podeDesfazer) {
      if (d.situacao === 'autorizada' || d.situacao === 'cancelada' || d.situacao === 'denegada') {
        await this.consultar(id, empresaId).catch(() => undefined);
      }
      const msg: Record<string, string> = {
        autorizada: `A SEFAZ JÁ AUTORIZOU a nota ${nota.numero} — ela foi atualizada para "autorizada" e não precisa ser reenviada.`,
        processando: `A SEFAZ ainda está processando a nota ${nota.numero}. Aguarde alguns instantes — se ela for rejeitada, o Reenviar fica disponível.`,
        denegada: `A nota ${nota.numero} foi DENEGADA pela SEFAZ (${d.motivo}). O número fica consumido — regularize a situação e emita outra nota.`,
        cancelada: `A nota ${nota.numero} consta CANCELADA na SEFAZ — o registro foi atualizado.`,
        indefinida: `Não consegui confirmar na SEFAZ a situação da nota ${nota.numero} (${d.motivo}). Nada foi reenviado — tente de novo em instantes.`,
      };
      throw new ConflictException(msg[d.situacao] ?? msg.indefinida);
    }

    // 2) Cadastro atual do destinatário sobre o envio original.
    const destinatario = await this.destinatarioAtualDaNota(nota);
    const prep = prepararReenvio(nota.payloadJson, destinatario, new Date());
    if (prep.bloqueio) throw new BadRequestException(prep.bloqueio);

    // 3) Referência nova: a Focus guarda a rejeição da referência antiga.
    const filialSeq = await this.prisma.filial.update({ where: { id: filial.id }, data: { reemissaoSeq: { increment: 1 } } });
    const numeroSeq = Number(String(nota.numero).split('/').pop());
    const emissao = await this.emitirFocusNfe(token, `NFE-${filial.id}-${nota.serie}-${numeroSeq}`, prep.payload, filial.nfeAmbiente, filialSeq);

    if (emissao.status === 'rejeitada') {
      // Recusada já na entrada (schema/validação da Focus): a nota continua rejeitada,
      // agora com o motivo NOVO, para o usuário ver o que ainda falta corrigir.
      await this.prisma.notaFiscal.update({ where: { id }, data: { status: 'rejeitada', motivo: emissao.motivo } });
      this.logger.warn(`Reenvio da NF ${nota.numero} por ${usuario}: recusado na entrada (${emissao.motivo}).`);
      return { id, numero: nota.numero, status: 'rejeitada' as const, motivo: emissao.motivo, alteracoes: prep.alteracoes, destinatarioAtualizado: !!destinatario };
    }

    await this.prisma.notaFiscal.update({
      where: { id },
      data: {
        ...this.resumoFiscalPayload(prep.payload),
        status: emissao.status,
        chave: emissao.chave,
        protocolo: emissao.protocolo,
        focusRef: emissao.ref ?? nota.focusRef,
        motivo: emissao.motivo,
        emitidaEm: new Date(),
      },
    });

    // A autorização costuma sair em segundos: espera um pouco para o clique já
    // devolver o resultado final (autorizada ou o novo motivo de rejeição).
    let atual: { status: NFeStatus; motivo: string | null; chave: string | null } = { status: emissao.status, motivo: emissao.motivo, chave: emissao.chave };
    for (let i = 0; i < 4 && atual.status === 'pendente'; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      const c = await this.consultar(id, empresaId).catch(() => null);
      if (c) atual = { status: c.status, motivo: c.motivo, chave: c.chave };
    }
    this.logger.log(`NF ${nota.numero} reenviada por ${usuario}: ${atual.status}${prep.alteracoes.length ? ' · ' + prep.alteracoes.join('; ') : ''}.`);
    return { id, numero: nota.numero, status: atual.status, motivo: atual.motivo, chave: atual.chave, alteracoes: prep.alteracoes, destinatarioAtualizado: !!destinatario };
  }

  /**
   * Cadastro ATUAL do destinatário de uma nota já emitida — mesma escolha da
   * emissão: a UNIDADE do cliente quando o pedido aponta uma com CNPJ próprio,
   * senão o cliente. Nota para fornecedor/facção (remessa, devolução de compra)
   * devolve null: o destinatário não é cliente e o envio é repetido como estava.
   */
  private async destinatarioAtualDaNota(nota: NotaFiscal): Promise<Cliente | null> {
    if (nota.fornecedorId || nota.notaEntradaId) return null;
    const pedido = nota.pedidoId ? await this.prisma.pedido.findUnique({ where: { id: nota.pedidoId }, select: { clienteId: true, clienteUnidadeId: true } }) : null;
    const exp = !pedido && nota.expedicaoId ? await this.prisma.expedicao.findUnique({ where: { id: nota.expedicaoId }, select: { clienteId: true } }) : null;
    const clienteId = pedido?.clienteId ?? exp?.clienteId ?? null;
    if (clienteId) {
      const cliente = await this.prisma.cliente.findUnique({ where: { id: clienteId } });
      if (!cliente || cliente.empresaId !== nota.empresaId) return null;
      if (pedido?.clienteUnidadeId) {
        const uni = await this.prisma.clienteUnidade.findUnique({ where: { id: pedido.clienteUnidadeId } });
        if (uni && uni.clienteId === cliente.id && uni.cnpjCpf) {
          return {
            ...cliente,
            nome: uni.nome || cliente.nome,
            cnpjCpf: uni.cnpjCpf,
            inscricaoEstadual: uni.inscricaoEstadual ?? cliente.inscricaoEstadual,
            indicadorIE: uni.indicadorIE ?? cliente.indicadorIE,
            logradouro: uni.logradouro ?? cliente.logradouro,
            numeroEndereco: uni.numeroEndereco ?? cliente.numeroEndereco,
            bairro: uni.bairro ?? cliente.bairro,
            municipio: uni.municipio ?? cliente.municipio,
            codMunicipio: uni.codMunicipio ?? cliente.codMunicipio,
            uf: uni.uf ?? cliente.uf,
            cep: uni.cep ?? cliente.cep,
            email: uni.email ?? cliente.email,
          };
        }
      }
      return cliente;
    }
    // Nota avulsa: acha o cliente pelo documento que foi na nota (só se for único).
    const p = (nota.payloadJson ?? {}) as Record<string, unknown>;
    const doc = digitos(String(p['cnpj_destinatario'] ?? p['cpf_destinatario'] ?? ''));
    if (!doc) return null;
    const mascara = doc.length === 14
      ? doc.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
      : doc.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
    const achados = await this.prisma.cliente.findMany({ where: { empresaId: nota.empresaId, cnpjCpf: { in: [doc, mascara] } }, take: 2 });
    return achados.length === 1 ? achados[0] : null;
  }

  /**
   * CANCELAR ENVIO — desfaz uma nota que foi enviada e NÃO virou documento
   * fiscal (a SEFAZ recusou, ou ela nem chegou ao provedor).
   *
   * Não é o cancelamento na SEFAZ: aquele é para nota AUTORIZADA, com
   * justificativa e prazo. E não é o Excluir às cegas: aqui o sistema PERGUNTA
   * ao provedor o que aconteceu com a nota antes de tocar em qualquer coisa
   * (regras em cancelar-envio.ts):
   *  - rejeitada / nunca enviada → apaga o registro, libera a expedição para
   *    reemitir e devolve o número (se for o último), sem abrir buraco na série;
   *  - já autorizada → NÃO desfaz: atualiza a nota aqui e avisa que o caminho é
   *    o cancelamento na SEFAZ (apagar deixaria nota válida sem controle);
   *  - na fila da SEFAZ / sem resposta → NÃO desfaz e avisa para tentar de novo.
   */
  async cancelarEnvio(id: number, empresaId: number, usuario: string) {
    const nota = await this.prisma.notaFiscal.findUnique({ where: { id } });
    if (!nota || nota.empresaId !== empresaId) throw new NotFoundException(`Nota ${id} não encontrada.`);
    if (nota.status === 'autorizada') {
      throw new ConflictException(`A nota ${nota.numero} já está AUTORIZADA — não há envio a cancelar. Use "Cancelar" (cancelamento na SEFAZ, com justificativa).`);
    }
    if (nota.status === 'cancelada') throw new ConflictException(`A nota ${nota.numero} já está cancelada.`);

    let situacao: 'rejeitada' | 'nao_enviada' | 'simulada' = 'simulada';
    let motivoSefaz: string | null = null;

    if (nota.provedor === 'focusnfe') {
      const filial = nota.filialId ? await this.prisma.filial.findUnique({ where: { id: nota.filialId } }) : null;
      const token = this.tokenDaFilial(filial);
      if (!token) throw new BadRequestException('Provedor Focus não configurado (sem token) — não dá para confirmar a situação da nota na SEFAZ.');
      const ref = this.refDaNota(nota);
      const respostas: RespostaProvedor[] = [];
      for (const amb of this.ambientesParaLeitura(filial?.nfeAmbiente)) {
        const r = await this.consultarFocusUm(token, ref, amb);
        respostas.push({ http: r.http, status: r.status, codigo: r.codigo, motivo: r.motivo });
        if (r.status) break; // a nota existe neste ambiente — não precisa perguntar ao outro
      }
      const d = decidirCancelamentoDeEnvio(respostas);
      if (!d.podeDesfazer) {
        if (d.situacao === 'autorizada' || d.situacao === 'cancelada' || d.situacao === 'denegada') {
          // Traz a nota para a situação real antes de avisar (ela não é mais "pendente").
          await this.consultar(id, empresaId).catch(() => undefined);
        }
        const msg: Record<string, string> = {
          autorizada: `A SEFAZ JÁ AUTORIZOU a nota ${nota.numero} — não há mais envio a cancelar. Ela foi atualizada para "autorizada"; para desfazer, use "Cancelar" (cancelamento na SEFAZ, com justificativa, dentro do prazo legal).`,
          processando: `A SEFAZ ainda está processando a nota ${nota.numero}. Não existe como interromper um envio em andamento — aguarde alguns instantes e tente de novo.`,
          denegada: `A nota ${nota.numero} foi DENEGADA pela SEFAZ (${d.motivo}). O número fica consumido e não há envio a cancelar — regularize a situação e emita outra nota.`,
          cancelada: `A nota ${nota.numero} já consta CANCELADA na SEFAZ — o registro foi atualizado.`,
          indefinida: `Não consegui confirmar na SEFAZ a situação da nota ${nota.numero} (${d.motivo}). O envio NÃO foi cancelado — tente de novo em instantes.`,
        };
        throw new ConflictException(msg[d.situacao] ?? msg.indefinida);
      }
      situacao = d.situacao === 'nao_enviada' ? 'nao_enviada' : 'rejeitada';
      motivoSefaz = d.motivo;
      // Grava o que a SEFAZ respondeu: é o status "rejeitada" que autoriza o
      // excluir() abaixo a devolver o número para a série.
      await this.prisma.notaFiscal.update({ where: { id }, data: { status: 'rejeitada', motivo: d.motivo } });
    }

    const r = await this.excluir(id, empresaId);
    this.logger.log(`Envio da NF ${nota.numero} cancelado por ${usuario} (${situacao}${motivoSefaz ? ': ' + motivoSefaz : ''}).`);
    return {
      cancelado: true,
      id,
      numero: nota.numero,
      situacao,
      motivoSefaz,
      numeroReutilizado: r.numeroReutilizado,
      expedicaoLiberada: nota.expedicaoId ?? null,
    };
  }

  /**
   * EXCLUI o registro local de uma nota NÃO autorizada (rejeitada/cancelada/
   * pendente-com-erro/simulada) e, se for o último número emitido, DEVOLVE o
   * sequencial para reutilização. Nota autorizada precisa ser cancelada antes.
   */
  async excluir(id: number, empresaId: number) {
    const nota = await this.prisma.notaFiscal.findUnique({ where: { id } });
    if (!nota || nota.empresaId !== empresaId) throw new NotFoundException(`Nota ${id} não encontrada.`);
    if (nota.status === 'autorizada') {
      throw new ConflictException('Nota AUTORIZADA não pode ser excluída — cancele na SEFAZ primeiro.');
    }
    const numeroSeq = Number(String(nota.numero).split('/').pop());
    // Só devolve o número se a nota NUNCA consumiu numeração na SEFAZ: rejeitada
    // (recusada) ou simulada. PENDENTE pode ser autorizada de forma assíncrona pela
    // SEFAZ — reusar o número gera colisão (duas notas no mesmo nº). CANCELADA já
    // consumiu o número. Nesses casos NÃO reutiliza.
    const podeReutilizar = nota.status === 'rejeitada' || nota.status === 'simulada';
    const resultado = await this.prisma.$transaction(async (tx) => {
      // ===== REVERSÃO DO DESMEMBRAMENTO (trava anti-duplicidade) =====
      // Excluir uma NF de venda parcial DEVE desfazer o que ela criou: senão sobram
      // conta a receber órfã e pedido-filho órfão, e o PAI fica abatido a mais
      // (foi o que gerou a duplicidade no PV123).
      // 1) Remove contas a receber NÃO pagas originadas nesta NF (recebível fantasma).
      await tx.contaReceber.deleteMany({ where: { notaFiscalId: id, pago: 0 } });
      // 2) Se a NF gerou um pedido-filho de desmembramento, restaura o PAI e apaga o filho.
      const filho = nota.pedidoId ? await tx.pedido.findUnique({ where: { id: nota.pedidoId }, include: { itens: true, ops: true } }) : null;
      if (filho?.pedidoPaiId) {
        const paga = await tx.contaReceber.count({ where: { pedidoId: filho.id, pago: { gt: 0 } } });
        if (paga > 0 || filho.ops.length > 0) {
          throw new ConflictException(`O pedido-filho ${filho.numero} tem recebível pago ou produção própria — cancele a NF (não exclua) para reverter com segurança.`);
        }
        const expNota = nota.expedicaoId ? await tx.expedicao.findUnique({ where: { id: nota.expedicaoId } }) : null;
        const snap = ((expNota?.itens as Array<{ pedidoItemId?: number; quantidade?: number; grade?: Record<string, number> | null }> | null) ?? []);
        if (!snap.length) {
          // Expedição já estornada (ou sem retrato): devolve pelo próprio filho.
          // As peças NÃO estão mais expedidas — só a quantidade/grade do pedido volta.
          const paiItens = await tx.pedidoItem.findMany({ where: { pedidoId: filho.pedidoPaiId } });
          for (const d of devolucaoPeloFilho(filho.itens, paiItens)) {
            const it = paiItens.find((p) => p.id === d.paiItemId)!;
            const data: Prisma.PedidoItemUpdateInput = { quantidade: { increment: d.quantidade } };
            if (d.grade) {
              const g = { ...((it.grade as Record<string, number> | null) ?? {}) };
              for (const [t, q] of Object.entries(d.grade)) g[t] = Number(g[t] ?? 0) + Number(q);
              data.grade = g as unknown as Prisma.InputJsonValue;
              it.grade = g as unknown as Prisma.JsonValue; // dois itens do filho no mesmo item do pai
            }
            await tx.pedidoItem.update({ where: { id: it.id }, data });
          }
        }
        for (const s of snap) {
          if (!s.pedidoItemId) continue;
          const it = await tx.pedidoItem.findUnique({ where: { id: s.pedidoItemId } });
          if (!it || it.pedidoId !== filho.pedidoPaiId) continue;
          const data: Prisma.PedidoItemUpdateInput = { quantidade: { increment: Number(s.quantidade || 0) }, quantidadeExpedida: { increment: Number(s.quantidade || 0) } };
          if (s.grade) {
            const g = { ...((it.grade as Record<string, number> | null) ?? {}) };
            const ge = { ...((it.gradeExpedida as Record<string, number> | null) ?? {}) };
            for (const [t, q] of Object.entries(s.grade)) { g[t] = Number(g[t] ?? 0) + Number(q); ge[t] = Number(ge[t] ?? 0) + Number(q); }
            data.grade = g as unknown as Prisma.InputJsonValue;
            data.gradeExpedida = ge as unknown as Prisma.InputJsonValue;
          }
          await tx.pedidoItem.update({ where: { id: it.id }, data });
        }
        // Apaga o filho (só existia por causa desta NF). CRs remanescentes já foram removidas acima.
        await tx.contaReceber.deleteMany({ where: { pedidoId: filho.id } });
        await tx.pedidoItem.deleteMany({ where: { pedidoId: filho.id } });
        await tx.pedido.delete({ where: { id: filho.id } });
        // Reavalia o PAI a partir dos itens restaurados.
        const itPai = await tx.pedidoItem.findMany({ where: { pedidoId: filho.pedidoPaiId }, select: { quantidade: true, valorUnit: true } });
        const totalPai = itPai.reduce((s, i) => s + i.quantidade, 0);
        const vPai = itPai.reduce((s, i) => s + i.quantidade * Number(i.valorUnit), 0);
        // Sem a expedição e sem outra expedição no pai, nada saiu: o pedido volta a ser expedível.
        const semExpedicao = !expNota && (await tx.expedicao.count({ where: { pedidoId: filho.pedidoPaiId } })) === 0;
        await tx.pedido.update({
          where: { id: filho.pedidoPaiId },
          data: semExpedicao && totalPai > 0
            ? { valorTotal: new Prisma.Decimal(vPai.toFixed(2)), etapa: 'estoque', status: 'Pronto para expedição' }
            : { valorTotal: new Prisma.Decimal(vPai.toFixed(2)), etapa: totalPai > 0 ? 'parcial' : 'concluido', status: totalPai > 0 ? `Parcial — faltam ${totalPai} pç` : 'Concluído' },
        });
      }
      await tx.notaFiscal.delete({ where: { id } });
      // Libera a expedição: se ela apontava esta NF, limpa o vínculo p/ poder REEMITIR.
      if (nota.expedicaoId) {
        await tx.expedicao.updateMany({ where: { id: nota.expedicaoId, nf: nota.numero }, data: { nf: null } });
      }
      let numeroReutilizado: number | null = null;
      if (podeReutilizar && nota.filialId) {
        const filial = await tx.filial.findUnique({ where: { id: nota.filialId } });
        // Só devolve o número se ele for o ÚLTIMO consumido (senão abriria buraco).
        if (filial && numeroSeq === filial.nfeProximoNumero - 1) {
          await tx.filial.update({ where: { id: nota.filialId }, data: { nfeProximoNumero: numeroSeq } });
          numeroReutilizado = numeroSeq;
        }
      }
      return { numeroReutilizado };
    }, { maxWait: 15_000, timeout: 30_000 });
    return { excluido: true, id, numero: nota.numero, numeroReutilizado: resultado.numeroReutilizado };
  }

  /**
   * Envia a NF (DANFE em PDF + XML) por e-mail ao cliente. Baixa os arquivos
   * na Focus quando a nota está autorizada. Aceita e-mail informado; senão
   * tenta o e-mail do cliente do pedido vinculado.
   */
  async enviarPorEmail(id: number, empresaId: number, emailInformado?: string, copiaPara?: string) {
    const nota = await this.prisma.notaFiscal.findUnique({ where: { id } });
    if (!nota || nota.empresaId !== empresaId) throw new NotFoundException(`Nota ${id} não encontrada.`);

    // Destino: e-mail informado ou o do cliente do pedido vinculado.
    let destino = emailInformado?.trim();
    let nomeCliente = '';
    if (nota.pedidoId) {
      const ped = await this.prisma.pedido.findUnique({ where: { id: nota.pedidoId }, include: { cliente: true } });
      nomeCliente = ped?.cliente?.nome ?? '';
      if (!destino) destino = ped?.cliente?.email ?? undefined;
    }
    if (!destino) throw new BadRequestException('Informe o e-mail de destino (a nota não tem cliente vinculado com e-mail).');

    const anexos: Array<{ filename: string; content: Buffer; contentType?: string }> = [];
    if (nota.provedor === 'focusnfe' && nota.status === 'autorizada') {
      const filial = nota.filialId ? await this.prisma.filial.findUnique({ where: { id: nota.filialId } }) : null;
      const token = this.tokenDaFilial(filial);
      if (token) {
        const arq = await this.baixarArquivosFocus(token, this.refDaNota(nota), filial?.nfeAmbiente);
        const nome = String(nota.numero).replace('/', '-');
        if (arq.pdf) anexos.push({ filename: `NFe-${nome}.pdf`, content: arq.pdf, contentType: 'application/pdf' });
        if (arq.xml) anexos.push({ filename: `NFe-${nome}.xml`, content: arq.xml, contentType: 'application/xml' });
      }
    }

    // Linha do PIX no corpo (nas NFs de venda; remessa não tem cobrança).
    let pagamentoTxt = '';
    if (nota.tipo !== 'remessa') {
      const filPag = await this.prisma.filial.findFirst({ where: nota.filialId ? { id: nota.filialId } : { empresaId, matriz: true }, select: { dadosBancarios: true } });
      const linhaPix = String(filPag?.dadosBancarios || '').split(/[\r\n]+/).map((l) => l.trim()).find((l) => /pix/i.test(l));
      if (linhaPix) pagamentoTxt = `\n\nPara pagamento — ${linhaPix}`;
    }
    // Nome do remetente = empresa/filial emissora da NF (HC QUALITY / YEREVAN / CHERKESIAN...).
    const filMarca = await this.prisma.filial.findFirst({ where: nota.filialId ? { id: nota.filialId } : { empresaId, matriz: true }, select: { nome: true, nomeFantasia: true } });
    const marca = (filMarca?.nomeFantasia || filMarca?.nome || 'GRUPO CHERKESIAN').trim();
    // Cópia (CC): valida cada e-mail informado e junta aos destinatários.
    const reEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
    const ccs = (copiaPara || '').split(/[,;\s]+/).map((e) => e.trim()).filter((e) => e && reEmail.test(e));
    const paraFinal = [destino, ...ccs].filter(Boolean).join(', ');
    const r = await this.email.enviar({
      para: paraFinal,
      remetenteNome: marca,
      assunto: `NF-e ${nota.numero} — ${marca}`,
      texto: `Olá${nomeCliente ? ' ' + nomeCliente : ''},\n\nSegue em anexo a nota fiscal eletrônica nº ${nota.numero}` +
        (nota.chave ? ` (chave ${nota.chave})` : '') + `.` + pagamentoTxt + `\n\nAtenciosamente,\n${marca}`,
      anexos: anexos.length ? anexos : undefined,
    });
    return { enviado: r.enviado, simulado: r.simulado, para: destino, anexos: anexos.length, detalhe: r.detalhe };
  }

  /**
   * Baixa um arquivo da nota (DANFE em PDF ou XML) para download/impressão.
   * Retorna o conteúdo + nome + content-type; erro claro se não disponível.
   */
  async baixarArquivo(id: number, empresaId: number, tipo: 'danfe' | 'xml') {
    const nota = await this.prisma.notaFiscal.findUnique({ where: { id } });
    if (!nota || nota.empresaId !== empresaId) throw new NotFoundException(`Nota ${id} não encontrada.`);
    if (nota.provedor !== 'focusnfe') throw new BadRequestException('Nota simulada não possui DANFE/XML oficial.');
    if (!['autorizada', 'cancelada'].includes(nota.status)) {
      throw new BadRequestException('DANFE/XML só ficam disponíveis após a autorização da SEFAZ.');
    }
    const filial = nota.filialId ? await this.prisma.filial.findUnique({ where: { id: nota.filialId } }) : null;
    const token = this.tokenDaFilial(filial);
    if (!token) throw new BadRequestException('Provedor Focus não configurado (sem token).');
    const arq = await this.baixarArquivosFocus(token, this.refDaNota(nota), filial?.nfeAmbiente, tipo);
    const nome = String(nota.numero).replace('/', '-');
    if (tipo === 'danfe') {
      if (!arq.pdf) throw new BadRequestException('DANFE ainda não disponível na Focus. Tente novamente em instantes.');
      return { content: arq.pdf, filename: `DANFE-${nome}.pdf`, contentType: 'application/pdf' };
    }
    if (!arq.xml) throw new BadRequestException('XML ainda não disponível na Focus. Tente novamente em instantes.');
    return { content: arq.xml, filename: `NFe-${nome}.xml`, contentType: 'application/xml' };
  }

  /**
   * PRÉVIA da DANFE (sem valor fiscal) — renderizada pelo ERP a partir dos dados
   * da nota (emitente/destinatário/itens), com marca d'água "NF SEM VALOR FISCAL".
   * Serve para conferir como a NF ficou ANTES de autorizar na SEFAZ.
   */
  async previaDanfe(id: number, empresaId: number) {
    const nota = await this.prisma.notaFiscal.findUnique({ where: { id }, include: { filial: true } });
    if (!nota || nota.empresaId !== empresaId) throw new NotFoundException(`Nota ${id} não encontrada.`);

    const end = (o: { logradouro?: string | null; numeroEndereco?: string | null; bairro?: string | null; municipio?: string | null; uf?: string | null; cep?: string | null } | null) =>
      o ? [o.logradouro, o.numeroEndereco, o.bairro, o.municipio && o.uf ? `${o.municipio}/${o.uf}` : o.municipio, o.cep].filter(Boolean).join(', ') : '';

    // FONTE PRINCIPAL: o payload salvo na emissão (tem itens + destinatário exatos da NF,
    // inclusive nas notas avulsas/remessa que não vêm de expedição nem pedido).
    const pj = nota.payloadJson as Record<string, unknown> | null;
    const pjItens = pj && Array.isArray((pj as { items?: unknown[] }).items) ? ((pj as { items: Array<Record<string, unknown>> }).items) : [];
    if (pjItens.length) {
      const num = (v: unknown) => Number(v) || 0;
      const linhas: PreviaNfeData['itens'] = pjItens.map((it) => {
        const q = num(it.quantidade_comercial); const vu = num(it.valor_unitario_comercial);
        return {
          codigo: (it.codigo_produto as string) ?? null,
          descricao: String(it.descricao ?? ''),
          ncm: (it.codigo_ncm as string) ?? null,
          cfop: (it.cfop as string) ?? nota.cfop ?? null,
          unidade: (it.unidade_comercial as string) ?? 'UN',
          qtd: q, vUnit: vu,
          vTotal: it.valor_bruto != null ? num(it.valor_bruto) : Number((vu * q).toFixed(2)),
        };
      });
      const produtosTot = Number(linhas.reduce((s, l) => s + l.vTotal, 0).toFixed(2));
      const s = (k: string) => { const v = pj?.[k]; return v != null && v !== '' ? String(v) : null; };
      const endDest = [s('logradouro_destinatario'), s('numero_destinatario'), s('bairro_destinatario'),
        s('municipio_destinatario') && s('uf_destinatario') ? `${s('municipio_destinatario')}/${s('uf_destinatario')}` : s('municipio_destinatario'),
        s('cep_destinatario')].filter(Boolean).join(', ');
      const data: PreviaNfeData = {
        numero: nota.numero, serie: nota.serie, cfop: nota.cfop, natureza: nota.natureza, emitidaEm: nota.emitidaEm, tipo: nota.tipo, status: nota.status,
        emitente: { nome: nota.filial?.nome ?? '—', cnpj: nota.filial?.cnpj, ie: nota.filial?.inscricaoEstadual, endereco: end(nota.filial) },
        destinatario: { nome: s('nome_destinatario') ?? '—', cnpj: s('cnpj_destinatario') ?? s('cpf_destinatario'), ie: s('inscricao_estadual_destinatario'), endereco: endDest || null },
        itens: linhas,
        totais: { produtos: produtosTot, total: Number(nota.valor), baseIcms: nota.baseIcms != null ? Number(nota.baseIcms) : null, valorIcms: nota.valorIcms != null ? Number(nota.valorIcms) : null },
        infoAdic: s('informacoes_adicionais_contribuinte'),
      };
      const pdf = await renderPreviaNfe(data);
      return { content: pdf, filename: `PREVIA-NF-${String(nota.numero).replace('/', '-')}.pdf`, contentType: 'application/pdf' };
    }

    // FALLBACK (notas antigas sem payload salvo): reconstrói de expedição/pedido.
    let clienteId: number | null = null;
    let itensSrc: Array<{ produtoId: number | null; descricao: string; cor?: string | null; quantidade: number; valorUnit: number; grade?: Record<string, number> | null }> = [];
    let pedido: { numero: string; ordemCompraCliente: string | null } | null = null;
    if (nota.expedicaoId) {
      const exp = await this.prisma.expedicao.findUnique({ where: { id: nota.expedicaoId } });
      clienteId = exp?.clienteId ?? null;
      const snap = (exp?.itens as Array<{ produtoId: number | null; descricao: string; cor?: string | null; quantidade: number; valorUnit: number; grade?: Record<string, number> | null }> | null) ?? [];
      itensSrc = snap.map((s) => ({ produtoId: s.produtoId ?? null, descricao: s.descricao, cor: s.cor ?? null, quantidade: Number(s.quantidade) || 0, valorUnit: Number(s.valorUnit) || 0, grade: s.grade ?? null }));
      if (exp?.pedidoId) pedido = await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, select: { numero: true, ordemCompraCliente: true } });
    } else if (nota.pedidoId) {
      const ped = await this.prisma.pedido.findUnique({ where: { id: nota.pedidoId }, include: { itens: true } });
      clienteId = ped?.clienteId ?? null;
      pedido = ped ? { numero: ped.numero, ordemCompraCliente: ped.ordemCompraCliente } : null;
      itensSrc = (ped?.itens ?? []).map((it) => ({ produtoId: it.produtoId, descricao: it.descricao, cor: it.cor, quantidade: it.quantidade, valorUnit: Number(it.valorUnit), grade: it.grade as Record<string, number> | null }));
    }
    const cliente = clienteId ? await this.prisma.cliente.findUnique({ where: { id: clienteId } }) : null;
    const pids = [...new Set(itensSrc.map((i) => i.produtoId).filter((x): x is number => x != null))];
    const prods = pids.length ? await this.prisma.produto.findMany({ where: { id: { in: pids } }, select: { id: true, codigo: true, ncm: true, cfop: true, unidadeComercial: true, codigosPorTamanho: true } }) : [];
    const pmap = new Map(prods.map((p) => [p.id, p]));

    const linhas: PreviaNfeData['itens'] = [];
    for (const it of itensSrc) {
      const p = it.produtoId ? pmap.get(it.produtoId) : undefined;
      const baseDesc = this.descComCor(it.descricao, it.cor);
      const codsTam = (p?.codigosPorTamanho && typeof p.codigosPorTamanho === 'object') ? (p.codigosPorTamanho as Record<string, string>) : null;
      const g = it.grade && Object.keys(it.grade).length ? it.grade : null;
      const ent = g ? Object.entries(g).filter(([, q]) => Number(q) > 0) : [];
      const soma = ent.reduce((s, [, q]) => s + Number(q), 0);
      // codOverride = código do cliente daquele tamanho (VIVARA etc.); senão o nosso código.
      const mk = (desc: string, qtd: number, codOverride?: string | null) => ({ codigo: (codOverride || p?.codigo) ?? null, descricao: desc, ncm: p?.ncm ?? null, cfop: p?.cfop ?? nota.cfop ?? null, unidade: p?.unidadeComercial ?? 'UN', qtd, vUnit: it.valorUnit, vTotal: Number((it.valorUnit * qtd).toFixed(2)) });
      if (ent.length && soma === Number(it.quantidade)) {
        for (const [tam, qtd] of ent) {
          const cc = codsTam ? String(codsTam[String(tam).toUpperCase()] ?? codsTam[tam] ?? '').trim() : '';
          linhas.push(mk(baseDesc + ' | TAM ' + tam + (cc ? ' · Cod ' + cc : ''), Number(qtd), cc || null));
        }
      } else if (Number(it.quantidade) > 0) linhas.push(mk(baseDesc, Number(it.quantidade)));
    }
    const produtosTot = Number(linhas.reduce((s, l) => s + l.vTotal, 0).toFixed(2));

    const data: PreviaNfeData = {
      numero: nota.numero, serie: nota.serie, cfop: nota.cfop, natureza: nota.natureza, emitidaEm: nota.emitidaEm, tipo: nota.tipo, status: nota.status,
      emitente: { nome: nota.filial?.nome ?? '—', cnpj: nota.filial?.cnpj, ie: nota.filial?.inscricaoEstadual, endereco: end(nota.filial) },
      destinatario: { nome: cliente?.nome ?? '—', cnpj: cliente?.cnpjCpf, ie: cliente?.inscricaoEstadual, endereco: end(cliente) },
      itens: linhas,
      totais: { produtos: produtosTot, total: Number(nota.valor), baseIcms: nota.baseIcms != null ? Number(nota.baseIcms) : null, valorIcms: nota.valorIcms != null ? Number(nota.valorIcms) : null },
      infoAdic: [pedido?.numero ? `Pedido de venda: ${pedido.numero}` : null, pedido?.ordemCompraCliente ? `Pedido de compra do cliente: ${pedido.ordemCompraCliente}` : null].filter(Boolean).join(' | ') || null,
    };
    const pdf = await renderPreviaNfe(data);
    return { content: pdf, filename: `PREVIA-NF-${String(nota.numero).replace('/', '-')}.pdf`, contentType: 'application/pdf' };
  }

  /**
   * Cruza o CFOP gravado no ERP com o CFOP REAL do XML autorizado (fonte fiscal).
   * Corrige as notas cujo CFOP ficou diferente do que foi transmitido à SEFAZ.
   */
  async sincronizarCfopXml(empresaId: number) {
    const notas = await this.prisma.notaFiscal.findMany({
      where: { empresaId, provedor: 'focusnfe', status: { in: ['autorizada', 'cancelada'] } },
      select: { id: true, numero: true, cfop: true },
      orderBy: { id: 'desc' },
    });
    let lidas = 0, alteradas = 0, falhas = 0;
    const mudancas: Array<{ numero: string; de: string | null; para: string }> = [];
    for (const n of notas) {
      const fis = await this.lerFiscalDoXml(n.id, empresaId);
      if (!fis || !fis.cfop) { falhas++; continue; }
      lidas++;
      const mudou = fis.cfop !== (n.cfop ?? '');
      await this.prisma.notaFiscal.update({ where: { id: n.id }, data: { cfop: fis.cfop, ...fis.totais } });
      if (mudou) { alteradas++; mudancas.push({ numero: n.numero, de: n.cfop ?? null, para: fis.cfop }); }
    }
    return { total: notas.length, lidas, alteradas, falhas, mudancas: mudancas.slice(0, 50) };
  }

  /** Lê CFOP(s) e os totais fiscais (ICMSTot) do XML autorizado. Null se indisponível. */
  private async lerFiscalDoXml(id: number, empresaId: number): Promise<{ cfop: string | null; totais: Record<string, Prisma.Decimal | null> } | null> {
    try {
      const arq = await this.baixarArquivo(id, empresaId, 'xml');
      const xml = arq.content.toString('utf8');
      const cfops = [...new Set([...xml.matchAll(/<CFOP>(\d{4})<\/CFOP>/g)].map((m) => m[1]))];
      // Totais da nota: bloco <ICMSTot> (fonte oficial dos valores fiscais).
      const bloco = /<ICMSTot>([\s\S]*?)<\/ICMSTot>/.exec(xml)?.[1] ?? xml;
      const tag = (t: string) => { const m = new RegExp(`<${t}>([\\d.]+)</${t}>`).exec(bloco); return m ? new Prisma.Decimal(m[1]) : null; };
      return {
        cfop: cfops.length ? cfops.join('/') : null,
        totais: {
          valorProdutos: tag('vProd'),
          baseIcms: tag('vBC'),
          valorIcms: tag('vICMS'),
          valorPis: tag('vPIS'),
          valorCofins: tag('vCOFINS'),
          valorIpi: tag('vIPI'),
        },
      };
    } catch {
      return null;
    }
  }

  /** Baixa DANFE (PDF) e XML da nota na Focus. Após autorizar, a Focus leva alguns
   *  segundos p/ publicar o DANFE/XML — tenta algumas vezes até o arquivo aparecer
   *  (evita o "ainda não disponível, tente novamente" logo após a autorização). */
  private async baixarArquivosFocus(token: string, ref: string, amb?: string | null, esperar: 'danfe' | 'xml' = 'danfe') {
    const auth = 'Basic ' + Buffer.from(token + ':').toString('base64');
    const campo = esperar === 'xml' ? 'caminho_xml_nota_fiscal' : 'caminho_danfe';
    // Descobre em qual host a nota realmente existe (ambiente pode divergir do global).
    let host = this.focusHost(amb);
    let det: Record<string, unknown> | undefined;
    for (let tentativa = 0; tentativa < 4; tentativa++) {
      for (const a of this.ambientesParaLeitura(amb)) {
        const h = this.focusHost(a);
        const d = (await (await fetch(`https://${h}/v2/nfe/${encodeURIComponent(ref)}`, { headers: { Authorization: auth } }).catch(() => null))?.json().catch(() => ({}))) as Record<string, unknown> | undefined;
        if (d && (d['caminho_xml_nota_fiscal'] || d['caminho_danfe'])) { host = h; det = d; }
        else if (!det) det = d;
      }
      if (det && det[campo]) break; // arquivo pedido já publicado
      if (tentativa < 3) await new Promise((r) => setTimeout(r, 1200)); // espera a Focus gerar
    }
    const baixar = async (caminho?: unknown): Promise<Buffer | null> => {
      if (!caminho || typeof caminho !== 'string') return null;
      try {
        const res = await fetch(`https://${host}${caminho}`, { headers: { Authorization: auth } });
        if (!res.ok) return null;
        return Buffer.from(await res.arrayBuffer());
      } catch {
        return null;
      }
    };
    return {
      pdf: await baixar(det?.['caminho_danfe']),
      xml: await baixar(det?.['caminho_xml_nota_fiscal']),
    };
  }

  private async cancelarFocus(token: string, ref: string, justificativa: string, amb?: string | null) {
    const url = `https://${this.focusHost(amb)}/v2/nfe/${encodeURIComponent(ref)}`;
    try {
      const res = await fetch(url, {
        method: 'DELETE',
        headers: { Authorization: 'Basic ' + Buffer.from(token + ':').toString('base64'), 'Content-Type': 'application/json' },
        body: JSON.stringify({ justificativa }),
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const status = String(body['status'] ?? '');
      if (res.ok || status === 'cancelado') return { ok: true as const, motivo: 'Cancelada.' };
      return { ok: false as const, motivo: (body['mensagem_sefaz'] as string) || JSON.stringify(body).slice(0, 300) };
    } catch (err) {
      return { ok: false as const, motivo: String(err) };
    }
  }

  /** Limpa o texto da carta de correção para o schema da SEFAZ (xCorrecao). */
  private sanitizarCorrecao(texto: string): string {
    return (texto || '')
      .replace(/[‐-―−]/g, '-')            // travessões/hífens especiais → -
      .replace(/[‘’‚‛]/g, "'")        // aspas simples curvas → '
      .replace(/[“”„‟]/g, '"')        // aspas duplas curvas → "
      .replace(/…/g, '...')                          // reticências → ...
      .replace(/[ \t\r\n]+/g, ' ')                   // nbsp/tab/quebra de linha → espaço
      .replace(/[^\x20-\xFF]/g, '')                       // remove fora de U+0020..U+00FF
      .replace(/ {2,}/g, ' ')                             // colapsa espaços
      .trim();
  }

  private async cartaCorrecaoFocus(token: string, ref: string, correcao: string, amb?: string | null) {
    const url = `https://${this.focusHost(amb)}/v2/nfe/${encodeURIComponent(ref)}/carta_correcao`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Basic ' + Buffer.from(token + ':').toString('base64'), 'Content-Type': 'application/json' },
        body: JSON.stringify({ correcao }),
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok || res.status === 202) return { ok: true as const, motivo: 'Enviada.' };
      return { ok: false as const, motivo: (body['mensagem_sefaz'] as string) || JSON.stringify(body).slice(0, 300) };
    } catch (err) {
      return { ok: false as const, motivo: String(err) };
    }
  }

  private async consultarFocus(token: string, ref: string, amb?: string | null) {
    // Tenta o ambiente configurado; se não vier status (host errado/401), tenta o oposto.
    let ultimo: { status: string; chave: string | null; protocolo: string | null; motivo: string } | null = null;
    for (const a of this.ambientesParaLeitura(amb)) {
      const r = await this.consultarFocusUm(token, ref, a);
      if (r.status) return r;
      ultimo = r;
    }
    return ultimo ?? { status: '', chave: null, protocolo: null, motivo: 'Consulta ao provedor: sem status.' };
  }

  private async consultarFocusUm(token: string, ref: string, amb?: string | null) {
    const url = `https://${this.focusHost(amb)}/v2/nfe/${encodeURIComponent(ref)}`;
    try {
      const res = await fetch(url, {
        headers: { Authorization: 'Basic ' + Buffer.from(token + ':').toString('base64') },
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const status = String(body['status'] ?? '');
      const erros = Array.isArray(body['erros'])
        ? (body['erros'] as Array<{ mensagem?: string }>).map((e) => e.mensagem).filter(Boolean).join('; ')
        : undefined;
      return {
        status,
        chave: (body['chave_nfe'] as string) ?? null,
        protocolo: (body['protocolo'] as string) ?? null,
        motivo:
          (body['mensagem_sefaz'] as string) ||
          erros ||
          (body['mensagem'] as string) ||
          `Consulta ao provedor: ${status || 'sem status'}.`,
        http: res.status,
        codigo: String(body['codigo'] ?? ''),
      };
    } catch (err) {
      this.logger.error(`Falha ao consultar Focus: ${String(err)}`);
      return { status: '', chave: null, protocolo: null, motivo: `Erro ao consultar: ${String(err)}`, http: 0, codigo: '' };
    }
  }

  // ===== Validação =====
  private validarFiscal(emitente: Filial, cliente: Cliente, qtdItens: number): string[] {
    const f: string[] = [];
    if (!emitente.cnpj) f.push('CNPJ da filial emissora');
    if (!emitente.inscricaoEstadual) f.push('Inscrição Estadual da filial');
    if (!emitente.municipio || !emitente.uf || !emitente.cep) f.push('Endereço fiscal da filial');
    if (!cliente.cnpjCpf) f.push('CNPJ/CPF do cliente');
    if (!cliente.municipio || !cliente.uf || !cliente.cep) f.push('Endereço fiscal do cliente');
    if (qtdItens === 0) f.push('itens no pedido');
    return f;
  }

  /** Acrescenta a cor à descrição do item — ajuda cliente/almoxarifado a identificar na entrega. */
  private descComCor(descricao: string, cor?: string | null): string {
    const c = (cor ?? '').trim();
    if (!c) return descricao;
    // Evita duplicar quando a cor já está escrita na descrição.
    if (descricao.toUpperCase().includes(c.toUpperCase())) return descricao;
    return `${descricao} - COR: ${c}`.slice(0, 120);
  }

  /** Acrescenta a grade de tamanhos à descrição do item (limite xProd 120). */
  private descComGrade(descricao: string, grade?: Record<string, number> | null): string {
    if (!grade || !Object.keys(grade).length) return descricao;
    const g = Object.entries(grade).map(([t, q]) => `${t}=${q}`).join(' ');
    return `${descricao} | Grade: ${g}`.slice(0, 120);
  }

  /**
   * Cada TAMANHO vira uma LINHA/ITEM próprio da NF (ex.: "CAMISETA - TAM P" 12 un).
   * Só explode quando a grade fecha com a quantidade do item (senão o total da NF
   * não bateria e a SEFAZ rejeitaria); nesse caso mantém 1 linha com a grade na descrição.
   */
  private explodirPorTamanho(
    itens: Array<{ descricao: string; quantidade: number; valorUnit: Prisma.Decimal; produtoId: number | null; grade?: Record<string, number> | null; ncm?: string | null }>,
  ): Array<{ descricao: string; quantidade: number; valorUnit: Prisma.Decimal; produtoId: number | null; ncm?: string | null; tam?: string | null }> {
    const out: Array<{ descricao: string; quantidade: number; valorUnit: Prisma.Decimal; produtoId: number | null; ncm?: string | null; tam?: string | null }> = [];
    for (const it of itens) {
      const g = it.grade;
      const ent = g ? Object.entries(g).filter(([, q]) => Number(q) > 0) : [];
      const soma = ent.reduce((s, [, q]) => s + Number(q), 0);
      if (ent.length && soma === Number(it.quantidade)) {
        for (const [tam, qtd] of ent) {
          // Reserva espaço p/ o TAM: corta a base (que pode já ter " - COR: X") só o
          // suficiente p/ o "| TAM XX" caber nos 120 caracteres — o tamanho NUNCA é cortado.
          const suf = ` | TAM ${tam}`;
          const base = it.descricao.slice(0, Math.max(0, 120 - suf.length));
          // Guarda o TAM p/ o montarPayload buscar o código do cliente daquele tamanho (cProd).
          out.push({ descricao: base + suf, quantidade: Number(qtd), valorUnit: it.valorUnit, produtoId: it.produtoId, ncm: it.ncm ?? null, tam });
        }
      } else if (Number(it.quantidade) > 0) {
        out.push({ descricao: this.descComGrade(it.descricao, g), quantidade: it.quantidade, valorUnit: it.valorUnit, produtoId: it.produtoId, ncm: it.ncm ?? null, tam: null });
      }
    }
    // Nunca envia linha com quantidade 0 para a NF (ex.: faturar só o conferido).
    return out.filter((o) => Number(o.quantidade) > 0);
  }

  // ===== Montagem do payload (formato Focus NFe) =====
  /** Extrai CFOP(s) distintos e a natureza de um payload Focus, p/ gravar na nota (contabilidade). */
  private resumoFiscalPayload(payload: unknown): { cfop: string | null; natureza: string | null; payloadJson: Prisma.InputJsonValue } {
    const pl = payload as { items?: Array<{ cfop?: string }>; natureza_operacao?: string } | null;
    const cfops = [...new Set((pl?.items || []).map((i) => String(i?.cfop || '').trim()).filter(Boolean))];
    // Guarda o payload íntegro (itens + destinatário) p/ a prévia da NF reconstruir a nota.
    return { cfop: cfops.length ? cfops.join('/') : null, natureza: pl?.natureza_operacao || null, payloadJson: (payload ?? {}) as Prisma.InputJsonValue };
  }

  /** CFOP conforme a operação: 5xxx dentro do estado, 6xxx interestadual. */
  private ajustarCfop(cfop: string, mesmaUf: boolean): string {
    const c = (cfop || '5101').replace(/\D/g, '').padStart(4, '0').slice(0, 4);
    const alvo = (mesmaUf ? '5' : '6') + c.slice(1);
    // Os CFOPs de "não contribuinte" (x107/x108) SÓ existem na versão
    // interestadual (6107/6108). No mercado interno usa-se 5101/5102.
    if (mesmaUf && alvo === '5107') return '5101';
    if (mesmaUf && alvo === '5108') return '5102';
    return alvo;
  }

  /** Referência da nota na Focus (avulsa usa prefixo NFEAV-, normal usa NFE-). */
  /**
   * Venda para entrega futura: devolve a NF de FATURAMENTO do pedido (ou da família
   * pai/filhos dele), se existir. É ela que cobrou o cliente e recolheu o imposto.
   *
   * A NF que sai depois, junto com a mercadoria, não pode cobrar de novo: já custou
   * cobrança em dobro e ICMS pago duas vezes (PV38, PV71, PV100 e PV101, set/2026).
   * A família importa porque o faturamento fica no pedido PAI e a entrega sai pelo
   * pedido-filho do faturamento parcial (PVxxx-N).
   */
  private async faturamentoDeVendaFutura(pedidoId?: number | null, pedidoPaiId?: number | null) {
    if (!pedidoId) return null;
    const raiz = pedidoPaiId ?? pedidoId;
    const familia = await this.prisma.pedido.findMany({
      where: { OR: [{ id: raiz }, { pedidoPaiId: raiz }] },
      select: { id: true },
    });
    const futuras = await this.prisma.notaFiscal.findMany({
      where: {
        pedidoId: { in: familia.map((f) => f.id) },
        tipo: 'faturamento',
        status: { in: ['pendente', 'autorizada', 'simulada'] },
      },
      // A CHAVE vem junto: a NF de entrega precisa REFERENCIAR a venda futura no XML.
      select: { id: true, numero: true, serie: true, chave: true, valor: true },
      orderBy: { id: 'asc' },
    });
    if (!futuras.length) return null;
    // Uma venda futura DEVOLVIDA não cobra mais nada — não pode travar a cobrança
    // da nota que vier depois. A devolução não muda o status da original (ela segue
    // 'autorizada'), então quem diz se ainda vale é a NF de devolução — e só
    // quando ela (somada às outras) cobre a nota INTEIRA: devolução parcial de
    // mercadoria não desfaz o faturamento.
    const devolvidas = await this.prisma.notaFiscal.findMany({
      where: { notaRefId: { in: futuras.map((f) => f.id) }, tipo: 'devolucao_venda', status: { in: ['pendente', 'autorizada', 'simulada'] } },
      select: { notaRefId: true, valor: true },
    });
    const devolvidoPorNota = new Map<number, number>();
    for (const d of devolvidas) {
      if (d.notaRefId == null) continue;
      devolvidoPorNota.set(d.notaRefId, (devolvidoPorNota.get(d.notaRefId) ?? 0) + Number(d.valor ?? 0));
    }
    const anulada = (f: { id: number; valor: unknown }) =>
      (devolvidoPorNota.get(f.id) ?? 0) >= Number(f.valor ?? 0) - 0.005;
    return futuras.find((f) => !devolvidoPorNota.has(f.id) || !anulada(f)) ?? null;
  }

  private refDaNota(nota: NotaFiscal): string {
    // Preferir a referência EXATA gravada na emissão (inclui o sufixo -rN de reemissão).
    if (nota.focusRef && nota.focusRef.trim()) return nota.focusRef.trim();
    const numeroSeq = Number(String(nota.numero).split('/').pop());
    const fid = nota.filialId ?? 0;
    // O prefixo TEM que ser o mesmo usado na emissão (emitirFocusNfe), senão a
    // consulta/cancelamento/DANFE pergunta por uma referência que não existe.
    let prefixo: string;
    if (nota.tipo === 'faturamento') prefixo = 'NFEFAT';
    else if (nota.tipo === 'devolucao_venda') prefixo = 'NFEDEVVEN';
    else if (nota.tipo === 'complemento_icms') prefixo = 'NFECOMP';
    else if (nota.tipo === 'devolucao') prefixo = 'NFEDEV';
    else if (nota.tipo === 'remessa_futura') prefixo = 'NFEREMF';
    else if (nota.tipo === 'remessa') prefixo = nota.controleFaccao ? 'NFEREM' : 'NFEREMAV';
    else if (nota.expedicaoId) prefixo = 'NFE';
    else prefixo = 'NFEAV';
    return `${prefixo}-${fid}-${nota.serie}-${numeroSeq}`;
  }

  /** Monta a cobrança (duplicatas) da NF a partir da forma de pagamento do pedido.
   *  Aceita "30 dias", "30/60/90", "à vista" etc. Divide o valor em parcelas iguais
   *  e retorna o 1º vencimento (usado também na conta a receber). */
  /** Dados de pagamento (banco/agência/conta/PIX/favorecido) da filial emitente,
   *  formatados numa linha para as informações complementares da NF — o cliente
   *  identifica e paga. Retorna null se a filial não tiver os dados cadastrados. */
  private dadosPagamentoTxt(filial: { dadosBancarios?: string | null } | null | undefined): string | null {
    const raw = (filial?.dadosBancarios || '').trim();
    if (!raw) return null;
    const limpo = raw.replace(/\s*[\r\n]+\s*/g, '; ').replace(/\s{2,}/g, ' ').trim();
    return `DADOS PARA PAGAMENTO: ${limpo}`;
  }

  /**
   * PARCELAMENTO nas informações complementares: nº da parcela, valor e
   * vencimento de cada uma.
   *
   * Regra do Herberth (28/12/2026): nota a prazo SEMPRE tem de trazer o
   * parcelamento. A Socred/FIDC antecipa título POR PARCELA e precisa ler na
   * própria nota quanto vence e quando. "Vencimento: 15/01, 30/01, 14/02" sem
   * o valor de cada parcela, ou "Forma de pagamento: A COMBINAR" sem parcela
   * nenhuma, custou carta de correção nas NFs 2906, 2908, 2910 e 2911.
   */
  private parcelamentoTxt(dups?: Array<{ data_vencimento: string; valor: number }>): string | undefined {
    if (!dups || !dups.length) return undefined;
    const n = dups.length;
    const brl = (v: number) => 'R$ ' + v.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return 'PARCELAMENTO: ' + dups
      .map((d, i) => `parcela ${i + 1}/${n} ${brl(Number(d.valor))} venc. ${d.data_vencimento.split('-').reverse().join('/')}`)
      .join('; ');
  }

  /** Forma de pagamento que é à vista de verdade — não há parcela a declarar. */
  private formaAVista(forma: string | null | undefined): boolean {
    return /vista|antecipad|pix|dinheiro|cart[aã]o|d[eé]bito/i.test(String(forma ?? ''));
  }

  /**
   * A TRAVA: venda a prazo não é transmitida sem parcelamento.
   *
   * "A COMBINAR", "boleto" ou forma em branco não dizem prazo nenhum — a nota
   * sairia sem duplicata e sem vencimento, e a CC-e depois é a única saída.
   * Barrar ANTES de transmitir não consome número nem gera nada na SEFAZ.
   */
  private exigirParcelamento(
    pedidoNumero: string | null | undefined,
    forma: string | null | undefined,
    dups: Array<unknown> | undefined,
  ): void {
    if (dups && dups.length) return;
    if (this.formaAVista(forma)) return;
    throw new BadRequestException(
      `A nota${pedidoNumero ? ' do pedido ' + pedidoNumero : ''} sairia sem o parcelamento: a forma de pagamento ` +
      `"${String(forma ?? '').trim() || 'em branco'}" não traz os prazos. Informe no pedido os dias de cada parcela ` +
      '(ex.: 30/45/60 ou 28 DDL) — ou "à vista" — e emita de novo.',
    );
  }

  /**
   * Cobrança a partir dos títulos que o DESPACHO SEM NF já lançou para esta
   * expedição. Só vale se os títulos somam o valor da nota e nenhum está
   * vencido (duplicata com vencimento antes da emissão é rejeitada); fora
   * disso devolve null e a nota usa a forma de pagamento do pedido.
   */
  private async cobrancaDosTitulosDoDespacho(
    empresaId: number,
    pedidoId: number | null | undefined,
    expedicaoNumero: string | null | undefined,
    valorNf: number,
  ): Promise<{ duplicatas: Array<{ numero: string; data_vencimento: string; valor: number }>; venctoTxt?: string; primeiroVenc: Date } | null> {
    if (!pedidoId || !expedicaoNumero) return null;
    const ts = await this.prisma.contaReceber.findMany({
      where: { empresaId, pedidoId, notaFiscalId: null, documento: expedicaoNumero },
      orderBy: { vencimento: 'asc' },
      select: { valor: true, vencimento: true },
    });
    if (!ts.length) return null;
    const soma = ts.reduce((s, t) => s + Number(t.valor), 0);
    if (Math.abs(soma - valorNf) > 0.01) return null;
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    if (ts.some((t) => new Date(t.vencimento) < hoje)) return null;
    const duplicatas = ts.map((t, i) => ({
      numero: String(i + 1).padStart(3, '0'),
      data_vencimento: new Date(t.vencimento).toISOString().slice(0, 10),
      valor: Number(Number(t.valor).toFixed(2)),
    }));
    return { duplicatas, venctoTxt: this.parcelamentoTxt(duplicatas), primeiroVenc: new Date(ts[0].vencimento) };
  }

  private duplicatasDePedido(forma: string | null | undefined, valor: number): {
    duplicatas?: Array<{ numero: string; data_vencimento: string; valor: number }>;
    venctoTxt?: string;
    primeiroVenc: Date;
  } {
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    // Ignora anotações entre parênteses (ex.: "30 dias (vencimento 27/09/2026)") p/ não
    // ler a DATA como se fossem parcelas. Só os dias de prazo (1..360) contam.
    const dias = [...String(forma ?? '').replace(/\([^)]*\)/g, ' ').matchAll(/\d+/g)]
      .map((m) => parseInt(m[0], 10))
      .filter((d) => d > 0 && d <= 360)
      .sort((a, b) => a - b);
    if (!dias.length) return { primeiroVenc: hoje }; // à vista / sem prazo → vence hoje
    const n = dias.length;
    const parcela = Number((valor / n).toFixed(2));
    const duplicatas = dias.map((d, i) => {
      const dt = new Date(hoje); dt.setDate(dt.getDate() + d);
      const v = i === n - 1 ? Number((valor - parcela * (n - 1)).toFixed(2)) : parcela;
      return { numero: String(i + 1).padStart(3, '0'), data_vencimento: dt.toISOString().slice(0, 10), valor: v };
    });
    const primeiroVenc = new Date(hoje); primeiroVenc.setDate(primeiroVenc.getDate() + dias[0]);
    const venctoTxt = this.parcelamentoTxt(duplicatas);
    return { duplicatas, venctoTxt, primeiroVenc };
  }

  /** Títulos a receber a partir da cobrança: UM por PARCELA (duplicata) com seu próprio
   *  valor e vencimento; sem parcelas (à vista), um único título pelo total. Assim o
   *  "A receber" mostra as parcelas reais em vez de um total que confunde. */
  private titulosReceber(
    dups: Array<{ data_vencimento: string; valor: number }> | undefined,
    valorTotal: number,
    primeiroVenc: Date,
  ): Array<{ valor: Prisma.Decimal; vencimento: Date }> {
    if (dups && dups.length) {
      return dups.map((d) => ({ valor: new Prisma.Decimal(Number(d.valor).toFixed(2)), vencimento: new Date(d.data_vencimento + 'T12:00:00') }));
    }
    return [{ valor: new Prisma.Decimal(Number(valorTotal).toFixed(2)), vencimento: primeiroVenc }];
  }

  /**
   * Títulos que a EXPEDIÇÃO já lançou por ter saído sem NF (expedicoes.lancarCobranca
   * grava o nº da expedição em `documento`). A nota emitida depois amarra ESTES e não
   * cria outros — senão o cliente paga duas vezes pela mesma entrega.
   *
   * O casamento é por pedido + nº DESTA expedição, nunca só pelo pedido: sem o
   * pedidoId o filtro pegaria todo título em aberto da empresa, e um pedido com
   * várias remessas tem um título por remessa — esta nota não pode puxar o da outra.
   */
  private async titulosDoDespachoSemNf(
    tx: { contaReceber: { findMany: (a: unknown) => Promise<Array<{ id: number }>> } },
    empresaId: number,
    pedidoId: number | null | undefined,
    expedicaoNumero: string,
  ): Promise<Array<{ id: number }>> {
    if (!pedidoId || !expedicaoNumero) return [];
    return tx.contaReceber.findMany({
      where: { empresaId, pedidoId, notaFiscalId: null, documento: expedicaoNumero },
      select: { id: true },
    });
  }

  /**
   * NF de REMESSA para industrialização (facção COM CNPJ). CFOP 5901 (mesma UF) / 6901,
   * ICMS suspenso (CST 50 / CSOSN 090), sem faturamento. Facção sem CNPJ vai por OS.
   * Emite SIMULADO enquanto não houver token — p/ a contabilidade validar o DANFE.
   */
  async emitirRemessa(controleFaccao: string, empresaId: number, usuario: string) {
    const kits = await this.prisma.kit.findMany({ where: { empresaId, controleFaccao } });
    if (!kits.length) throw new NotFoundException(`Nenhum kit no controle ${controleFaccao}.`);
    const faccaoId = kits[0].faccaoId;
    if (!faccaoId) throw new BadRequestException('Controle sem facção externa — produção interna não gera NF de remessa.');
    const faccao = await this.prisma.fornecedor.findUnique({ where: { id: faccaoId } });
    if (!faccao || faccao.empresaId !== empresaId) throw new NotFoundException('Facção não encontrada.');
    const cnpj = digitos(faccao.cnpjCpf || '');
    if (cnpj.length !== 14) throw new BadRequestException(`A facção "${faccao.nome}" não tem CNPJ — este envio segue por OS, não por NF de remessa.`);

    const ja = await this.prisma.notaFiscal.findFirst({ where: { empresaId, tipo: 'remessa', controleFaccao, retornadaEm: null, status: { in: ['pendente', 'autorizada', 'simulada'] } } });
    if (ja) throw new ConflictException(`O controle ${controleFaccao} já tem a NF de remessa ${ja.numero} em aberto (aguardando retorno).`);

    const filial = await this.prisma.filial.findFirst({ where: { empresaId, matriz: true }, orderBy: { id: 'asc' } });
    if (!filial) throw new NotFoundException('Nenhum CNPJ emissor configurado (matriz).');
    const token = this.tokenDaFilial(filial);

    // Produto/NCM/custo via OP de cada kit.
    const opIds = [...new Set(kits.map((k) => k.opId).filter((x): x is number => !!x))];
    const ops = opIds.length ? await this.prisma.oP.findMany({ where: { id: { in: opIds } }, select: { id: true, produtoId: true } }) : [];
    const prodDeOp = new Map(ops.map((o) => [o.id, o.produtoId]));
    const prodIds = [...new Set(ops.map((o) => o.produtoId).filter((x): x is number => !!x))];
    const produtos = prodIds.length ? await this.prisma.produto.findMany({ where: { id: { in: prodIds } } }) : [];
    const prodMap = new Map(produtos.map((p) => [p.id, p]));

    const itens = kits.map((k, idx) => {
      const pid = k.opId ? prodDeOp.get(k.opId) : null;
      const p = pid ? prodMap.get(pid) : undefined;
      const desc = [k.modelo, k.cor, k.tamanho ? 'TAM ' + k.tamanho : ''].filter(Boolean).join(' · ') || `Kit ${k.codigo}`;
      const valorUnit = p?.custo != null ? Number(p.custo) : 0;
      return {
        numero_item: idx + 1,
        codigo_produto: p?.codigo ?? k.codigo,
        descricao: desc.slice(0, 120),
        ncm: (p?.ncm ?? '').replace(/\D/g, '') || '00000000',
        unidade: p?.unidadeComercial ?? 'UN',
        quantidade: k.pecasTotal,
        valorUnit,
        origem: p?.origem ?? 0,
      };
    });
    const valorTotal = itens.reduce((s, i) => s + i.valorUnit * i.quantidade, 0);

    if (token) {
      const faltas: string[] = [];
      if (!faccao.logradouro) faltas.push('logradouro');
      if (!faccao.municipio) faltas.push('município');
      if (!faccao.uf) faltas.push('UF');
      if (!faccao.cep) faltas.push('CEP');
      if (faltas.length) throw new BadRequestException(`Dados fiscais da facção incompletos para emissão real: ${faltas.join('; ')}.`);
    }

    const serie = filial.nfeSerie;
    const numeroSeq = filial.nfeProximoNumero;
    const numeroNota = `${serie}/${String(numeroSeq).padStart(6, '0')}`;
    const cBenefFilial = (filial.cBenefRemessa ?? '').trim().toUpperCase().slice(0, 10) || undefined;
    const payload = this.montarPayloadRemessa(filial, faccao, itens, serie, numeroSeq, valorTotal, controleFaccao, cBenefFilial);
    const emissao = token
      ? await this.emitirFocusNfe(token, `NFEREM-${filial.id}-${serie}-${numeroSeq}`, payload, filial.nfeAmbiente, filial)
      : this.emitirSimulada();

    if (emissao.status === 'rejeitada') {
      return { status: 'rejeitada' as const, numero: numeroNota, motivo: emissao.motivo, provedor: emissao.provedor, payloadPreview: token ? undefined : payload };
    }

    const nota = await this.prisma.$transaction(async (tx) => {
      const criada = await tx.notaFiscal.create({
        data: {
          ...this.resumoFiscalPayload(payload),
          empresaId, filialId: filial.id, tipo: 'remessa', fornecedorId: faccao.id, controleFaccao,
          numero: numeroNota, serie, chave: emissao.chave, status: emissao.status, protocolo: emissao.protocolo, focusRef: emissao.ref ?? null,
          motivo: emissao.motivo, valor: new Prisma.Decimal(valorTotal.toFixed(2)), provedor: emissao.provedor, emitidaPor: usuario,
        },
      });
      await tx.filial.update({ where: { id: filial.id }, data: { nfeProximoNumero: numeroSeq + 1 } });
      await tx.kit.updateMany({ where: { empresaId, controleFaccao }, data: { remessaNfNumero: criada.numero } });
      return criada;
    }, { maxWait: 15_000, timeout: 30_000 });
    return token ? nota : { ...nota, payloadPreview: payload };
  }

  /**
   * NF de REMESSA para industrialização AVULSA (sem passar pela OS de facção):
   * escolhe o destinatário (facção/fornecedor com CNPJ) e os itens manualmente.
   * CFOP 5901/6901, ICMS suspenso, sem faturamento (não gera conta a receber).
   */
  async emitirRemessaAvulsa(
    dto: {
      fornecedorId: number;
      filialId?: number;
      itens: Array<{ produtoId?: number; descricao?: string; quantidade: number; valorUnit: number }>;
      naturezaOperacao?: string;
      referencia?: string;
      observacoes?: string;
      cBenef?: string;
    },
    empresaId: number,
    usuario: string,
  ) {
    const faccao = await this.prisma.fornecedor.findUnique({ where: { id: dto.fornecedorId } });
    if (!faccao || faccao.empresaId !== empresaId) throw new NotFoundException('Facção / fornecedor destinatário não encontrado.');

    let filial = dto.filialId ? await this.prisma.filial.findUnique({ where: { id: dto.filialId } }) : null;
    if (filial && filial.empresaId !== empresaId) filial = null;
    if (!filial) filial = await this.prisma.filial.findFirst({ where: { empresaId, matriz: true }, orderBy: { id: 'asc' } });
    if (!filial) throw new NotFoundException('Nenhum CNPJ emissor configurado (matriz).');
    const token = this.tokenDaFilial(filial);

    if (!dto.itens?.length) throw new BadRequestException('Informe ao menos um item para a remessa.');
    const itens: Array<{ numero_item: number; codigo_produto: string; descricao: string; ncm: string; unidade: string; quantidade: number; valorUnit: number; origem: number }> = [];
    let valorTotal = 0;
    for (let idx = 0; idx < dto.itens.length; idx++) {
      const it = dto.itens[idx];
      let p: Produto | null = null;
      if (it.produtoId) {
        p = await this.prisma.produto.findUnique({ where: { id: it.produtoId } });
        if (!p || p.empresaId !== empresaId) throw new NotFoundException(`Produto ${it.produtoId} não encontrado.`);
      }
      const descricao = (it.descricao ?? p?.descricao ?? '').trim();
      if (!descricao) throw new BadRequestException('Cada item precisa de descrição ou de um produto válido.');
      const quantidade = Number(it.quantidade);
      if (!(quantidade > 0)) throw new BadRequestException('Quantidade inválida em um item.');
      const valorUnit = Number(it.valorUnit != null ? it.valorUnit : p?.custo != null ? Number(p.custo) : 0);
      itens.push({
        numero_item: idx + 1,
        codigo_produto: p?.codigo ?? `ITEM${idx + 1}`,
        descricao: descricao.slice(0, 120),
        ncm: (p?.ncm ?? '').replace(/\D/g, '') || '00000000',
        unidade: p?.unidadeComercial ?? 'UN',
        quantidade,
        valorUnit,
        origem: p?.origem ?? 0,
      });
      valorTotal += valorUnit * quantidade;
    }

    // Mesma trava da NF avulsa: peça não se vende fracionada (ver quantidade-item.ts).
    const probRem = conferirQuantidades(itens);
    if (probRem.length) {
      throw new BadRequestException('Quantidade inválida — a remessa NÃO foi emitida: ' + probRem.join(' | '));
    }

    if (token) {
      const cnpj = digitos(faccao.cnpjCpf || '');
      const faltas: string[] = [];
      if (cnpj.length !== 14) faltas.push('CNPJ do destinatário');
      if (!faccao.logradouro) faltas.push('logradouro');
      if (!faccao.municipio) faltas.push('município');
      if (!faccao.uf) faltas.push('UF');
      if (!faccao.cep) faltas.push('CEP');
      if (faltas.length) throw new BadRequestException(`Dados fiscais do destinatário incompletos para emissão real: ${faltas.join('; ')}.`);
    }

    const serie = filial.nfeSerie;
    const numeroSeq = filial.nfeProximoNumero;
    const numeroNota = `${serie}/${String(numeroSeq).padStart(6, '0')}`;
    const referencia = (dto.referencia || 'AVULSA').trim().slice(0, 40);
    // cBenef: prioridade p/ o digitado na emissão; senão o padrão da filial (config fiscal).
    const cBenef = ((dto.cBenef ?? '').trim() || (filial.cBenefRemessa ?? '').trim()).toUpperCase().slice(0, 10) || undefined;
    const payload = this.montarPayloadRemessa(filial, faccao, itens, serie, numeroSeq, valorTotal, referencia, cBenef) as Record<string, unknown>;
    if (dto.naturezaOperacao?.trim()) payload.natureza_operacao = dto.naturezaOperacao.trim().slice(0, 60);
    if (dto.observacoes?.trim()) {
      payload.informacoes_adicionais_contribuinte = `${dto.observacoes.trim()} | ${payload.informacoes_adicionais_contribuinte ?? ''}`.slice(0, 5000);
    }

    const emissao = token
      ? await this.emitirFocusNfe(token, `NFEREMAV-${filial.id}-${serie}-${numeroSeq}`, payload, filial.nfeAmbiente, filial)
      : this.emitirSimulada();

    if (emissao.status === 'rejeitada') {
      return { status: 'rejeitada' as const, numero: numeroNota, motivo: emissao.motivo, provedor: emissao.provedor, payloadPreview: token ? undefined : payload };
    }

    const nota = await this.prisma.$transaction(async (tx) => {
      const criada = await tx.notaFiscal.create({
        data: {
          ...this.resumoFiscalPayload(payload),
          empresaId, filialId: filial!.id, tipo: 'remessa', fornecedorId: faccao.id,
          numero: numeroNota, serie, chave: emissao.chave, status: emissao.status, protocolo: emissao.protocolo, focusRef: emissao.ref ?? null,
          motivo: emissao.motivo, valor: new Prisma.Decimal(valorTotal.toFixed(2)), provedor: emissao.provedor, emitidaPor: usuario,
        },
      });
      await tx.filial.update({ where: { id: filial!.id }, data: { nfeProximoNumero: numeroSeq + 1 } });
      return criada;
    }, { maxWait: 15_000, timeout: 30_000 });
    return token ? nota : { ...nota, payloadPreview: payload };
  }

  /** Payload da NF de remessa p/ industrialização (CFOP 5901/6901, ICMS suspenso). */
  /**
   * NF-e de DEVOLUÇÃO de compra: sai da nota de ENTRADA que está sendo devolvida.
   * É uma nota de saída com finalidade 4, referenciando a chave da NF original —
   * é a referência que permite ao fornecedor tomar o crédito de volta.
   *
   * O ICMS é ESPELHADO da entrada (mesma base e mesma alíquota, proporcional à
   * quantidade devolvida); sem isso o fornecedor não consegue estornar.
   *
   * Nada aqui é emitido sozinho: `simular: true` devolve o rascunho completo com o
   * payload, sem mandar nada para a SEFAZ.
   */
  async emitirDevolucao(
    dto: {
      notaEntradaId: number;
      filialId?: number;
      cfop?: string;
      substituicaoTributaria?: boolean;
      naturezaOperacao?: string;
      observacoes?: string;
      baixarEstoque?: boolean;
      simular?: boolean;
      itens: Array<{ itemId: number; quantidade: number; valorUnit?: number; cst?: string; origem?: number; aliquotaIcms?: number; ncm?: string; codigo?: string }>;
    },
    empresaId: number,
    usuario: string,
  ) {
    const entrada = await this.prisma.notaEntrada.findUnique({
      where: { id: dto.notaEntradaId },
      include: { itens: true, fornecedor: true, filial: true },
    });
    if (!entrada || entrada.empresaId !== empresaId) throw new NotFoundException('Nota de entrada não encontrada.');
    if (!entrada.fornecedor) throw new BadRequestException('A nota de entrada não tem fornecedor vinculado — sem destinatário não há devolução.');
    const chaveRef = digitos(entrada.chave || '');
    if (chaveRef.length !== 44) {
      throw new BadRequestException(
        'A nota de entrada está sem a chave de acesso (44 dígitos). A devolução precisa referenciar a NF original — corrija a chave no cadastro da entrada antes de emitir.',
      );
    }

    let filial = dto.filialId ? await this.prisma.filial.findUnique({ where: { id: dto.filialId } }) : entrada.filial;
    if (filial && filial.empresaId !== empresaId) filial = null;
    if (!filial) filial = await this.prisma.filial.findFirst({ where: { empresaId, matriz: true }, orderBy: { id: 'asc' } });
    if (!filial) throw new NotFoundException('Nenhum CNPJ emissor configurado (matriz).');

    if (!dto.itens?.length) throw new BadRequestException('Escolha ao menos um item para devolver.');
    const regimeEmit = (filial.regimeTributario ?? (filial.crt === 1 ? 'simples' : 'lucro_presumido')) as string;
    const simplesEmit = regimeEmit === 'simples';
    /**
     * A DANFE imprime a tributação do ICMS num campo só ("100"), mas o XML quer os
     * dois separados: ORIGEM (1 dígito) + CST (2 dígitos). Então "100" = origem 1
     * (importação direta) + CST 00 (tributada integralmente) — foi assim que a
     * Focus rejeitou "Situacao tributaria (ICMS) invalida: 100".
     * No Simples o campo é CSOSN e tem 3 dígitos de verdade (101, 102, 500…),
     * então lá NÃO se divide — a origem vem do campo próprio.
     */
    const separaCst = (bruto: string, origemInformada?: number) => {
      const d = (bruto || '').replace(/\D/g, '');
      if (!simplesEmit && d.length === 3) {
        return { cst: d.slice(1), origem: origemInformada ?? Number(d[0]) };
      }
      return { cst: d, origem: origemInformada ?? 0 };
    };

    const porId = new Map(entrada.itens.map((i) => [i.id, i]));
    const linhas: Array<{ item: (typeof entrada.itens)[number]; quantidade: number; valorUnit: number; cst: string; origem: number; aliquota: number; ncm: string; codigo: string }> = [];
    for (const esc of dto.itens) {
      const it = porId.get(esc.itemId);
      if (!it) throw new BadRequestException(`Item ${esc.itemId} não pertence a esta nota de entrada.`);
      const q = Number(esc.quantidade);
      if (!(q > 0)) throw new BadRequestException(`Quantidade inválida no item "${it.descricao}".`);
      if (q > Number(it.quantidade) + 1e-6) {
        throw new BadRequestException(`Não dá para devolver ${q} de "${it.descricao}": a nota trouxe ${Number(it.quantidade)} ${it.unidade}.`);
      }
      const trib = separaCst((esc.cst ?? '').trim() || (filial.icmsCstPadrao ?? '00'), esc.origem);
      linhas.push({
        item: it,
        quantidade: q,
        valorUnit: Number(esc.valorUnit != null ? esc.valorUnit : Number(it.valorUnit)),
        cst: trib.cst,
        origem: trib.origem,
        aliquota: Number(esc.aliquotaIcms ?? 0),
        ncm: (esc.ncm ?? it.ncm ?? '').replace(/\D/g, ''),
        codigo: (esc.codigo ?? it.codigoFornecedor ?? '').trim(),
      });
    }

    // CFOP da devolução (regra da casa): dentro do estado 5202, fora 6202; com
    // substituição tributária, 5411/6411. Continua editável — se vier preenchido,
    // é o informado que vale.
    const mesmaUf = (filial.uf ?? '').toUpperCase() === (entrada.fornecedor.uf ?? '').toUpperCase();
    const cfop = (dto.cfop ?? '').replace(/\D/g, '').slice(0, 4) ||
      (dto.substituicaoTributaria ? (mesmaUf ? '5411' : '6411') : (mesmaUf ? '5202' : '6202'));

    const token = dto.simular ? undefined : this.tokenDaFilial(filial);
    if (token) {
      const f = entrada.fornecedor;
      const faltas: string[] = [];
      if (digitos(f.cnpjCpf || '').length !== 14) faltas.push('CNPJ');
      if (!f.logradouro) faltas.push('logradouro');
      if (!f.municipio) faltas.push('município');
      if (!f.uf) faltas.push('UF');
      if (!f.cep) faltas.push('CEP');
      if (faltas.length) throw new BadRequestException(`Cadastro do fornecedor ${f.nome} incompleto para emitir: falta ${faltas.join(', ')}.`);
    }

    const valorTotal = Number(linhas.reduce((s, l) => s + l.valorUnit * l.quantidade, 0).toFixed(2));
    const serie = filial.nfeSerie;
    const numeroSeq = filial.nfeProximoNumero;
    const numeroNota = `${serie}/${String(numeroSeq).padStart(6, '0')}`;
    const payload = this.montarPayloadDevolucao(filial, entrada.fornecedor, linhas, serie, numeroSeq, valorTotal, cfop, chaveRef, entrada, dto.naturezaOperacao, dto.observacoes);

    if (dto.simular) {
      return {
        status: 'rascunho' as const,
        numero: numeroNota,
        cfop,
        chaveReferenciada: chaveRef,
        valorTotal,
        itens: linhas.map((l) => ({
          descricao: l.item.descricao, quantidade: l.quantidade, unidade: l.item.unidade,
          valorUnit: l.valorUnit, valorTotal: Number((l.valorUnit * l.quantidade).toFixed(2)),
          cst: l.cst, origem: l.origem, aliquotaIcms: l.aliquota, icms: Number((l.valorUnit * l.quantidade * l.aliquota / 100).toFixed(2)),
        })),
        payloadPreview: payload,
        message: 'Rascunho — nada foi enviado à SEFAZ. Confira o CFOP e os valores antes de emitir.',
      };
    }

    const emissao = token
      ? await this.emitirFocusNfe(token, `NFEDEV-${filial.id}-${serie}-${numeroSeq}`, payload, filial.nfeAmbiente, filial)
      : this.emitirSimulada();

    if (emissao.status === 'rejeitada') {
      return { status: 'rejeitada' as const, numero: numeroNota, motivo: emissao.motivo, provedor: emissao.provedor, payloadPreview: token ? undefined : payload };
    }

    const nota = await this.prisma.$transaction(async (tx) => {
      const criada = await tx.notaFiscal.create({
        data: {
          ...this.resumoFiscalPayload(payload),
          empresaId, filialId: filial!.id, tipo: 'devolucao', fornecedorId: entrada.fornecedor!.id,
          notaEntradaId: entrada.id,
          numero: numeroNota, serie, chave: emissao.chave, status: emissao.status, protocolo: emissao.protocolo, focusRef: emissao.ref ?? null,
          motivo: emissao.motivo, valor: new Prisma.Decimal(valorTotal.toFixed(2)), provedor: emissao.provedor, emitidaPor: usuario,
        },
      });
      await tx.filial.update({ where: { id: filial!.id }, data: { nfeProximoNumero: numeroSeq + 1 } });
      // A mercadoria devolvida SAI do estoque — ela volta para o fornecedor.
      if (dto.baixarEstoque !== false) {
        for (const l of linhas) {
          if (l.item.materialId) {
            await tx.material.update({ where: { id: l.item.materialId }, data: { saldo: { decrement: new Prisma.Decimal(l.quantidade.toFixed(4)) } } });
          }
        }
      }
      return criada;
    }, { maxWait: 15_000, timeout: 30_000 });
    return token ? nota : { ...nota, payloadPreview: payload };
  }

  /**
   * NF de ENTRADA de DEVOLUÇÃO DE VENDA (anulação) — emitida pela PRÓPRIA empresa
   * para desfazer uma NF de venda que não dá para cancelar (passou das 24h) e que
   * a CC-e não corrige, como destinatário errado (CC-e não troca destinatário).
   *
   * Entra como documento de ENTRADA (tipo_documento 0, CFOP 1202/2202, finalidade 4)
   * referenciando a chave da nota original, espelhando os MESMOS tributos — é o
   * espelho que estorna o débito. Depois reemite-se a venda nos dados corretos.
   *
   * NÃO mexe no estoque: a anulação é documental, a mercadoria física não voltou.
   * Devolução com retorno físico é outro fluxo (estorno da expedição).
   */
  async emitirDevolucaoVenda(
    dto: {
      notaFiscalId: number;
      modo?: 'anulacao' | 'devolucao';
      itens?: Array<{ numeroItem: number; quantidade: number }>;
      cfop?: string;
      naturezaOperacao?: string;
      observacoes?: string;
      estornarTitulo?: boolean;
      simular?: boolean;
    },
    empresaId: number,
    usuario: string,
  ) {
    const orig = await this.prisma.notaFiscal.findUnique({ where: { id: dto.notaFiscalId } });
    if (!orig || orig.empresaId !== empresaId) throw new NotFoundException(`Nota ${dto.notaFiscalId} não encontrada.`);
    if (orig.status !== 'autorizada') {
      throw new BadRequestException(`Só dá para devolver nota autorizada — a ${orig.numero} está "${orig.status}". Se ainda dá para cancelar, cancele (é mais simples e sem custo).`);
    }
    if (!['venda', 'faturamento'].includes(orig.tipo)) {
      throw new BadRequestException(`A ${orig.numero} é do tipo "${orig.tipo}" — esta rota devolve nota de VENDA.`);
    }
    const chaveRef = digitos(orig.chave || '');
    if (chaveRef.length !== 44) {
      throw new BadRequestException(`A ${orig.numero} está sem chave de acesso (44 dígitos). A devolução precisa referenciar a nota original.`);
    }
    // Mercadoria que VOLTOU (parcial ou total) × anulação documental da nota inteira.
    const retorno = dto.modo === 'devolucao' || (Array.isArray(dto.itens) && dto.itens.length > 0);
    const anteriores = await this.prisma.notaFiscal.findMany({
      where: { notaRefId: orig.id, tipo: 'devolucao_venda', status: { in: ['pendente', 'autorizada', 'simulada'] } },
      select: { numero: true, payloadJson: true },
      orderBy: { id: 'asc' },
    });
    if (!retorno && anteriores.length) {
      throw new ConflictException(`A ${orig.numero} já foi devolvida pela nota ${anteriores.map((a) => a.numero).join(', ')}.`);
    }

    const pay = (orig.payloadJson ?? null) as Record<string, unknown> | null;
    const itensOrig = pay && Array.isArray(pay.items) ? (pay.items as Array<Record<string, unknown>>) : [];
    if (!itensOrig.length) {
      throw new BadRequestException(`A ${orig.numero} não tem os itens gravados (emitida antes do registro do payload). Emita a devolução pelo painel da Focus.`);
    }
    const disponiveis = linhasDisponiveis(
      itensOrig,
      anteriores.map((a) => {
        const p = (a.payloadJson ?? {}) as Record<string, unknown>;
        return Array.isArray(p.items) ? (p.items as Array<Record<string, unknown>>) : [];
      }),
    );
    let itensDev: Array<Record<string, unknown>> = itensOrig;
    if (retorno) {
      // Sem itens = devolve tudo o que ainda não voltou.
      const pedido = dto.itens?.length
        ? dto.itens
        : disponiveis.filter((d) => d.disponivel > 0).map((d) => ({ numeroItem: d.numeroItem, quantidade: d.disponivel }));
      try {
        itensDev = montarItensDevolucao(itensOrig, disponiveis, pedido);
      } catch (e) {
        throw new BadRequestException(`${(e as Error).message} (NF ${orig.numero})`);
      }
    }
    const parcial = retorno && (anteriores.length > 0 || totalItens(itensDev) < Number(orig.valor) - 0.005);
    const filial = orig.filialId ? await this.prisma.filial.findUnique({ where: { id: orig.filialId } }) : null;
    if (!filial) throw new NotFoundException('CNPJ emissor da nota original não encontrado.');

    // CFOP de ENTRADA por devolução de venda: 1202 dentro do estado, 2202 fora.
    // Continua editável — se a contabilidade informar outro, é o informado que vale.
    const ufDest = String(pay?.uf_destinatario ?? '').toUpperCase();
    const mesmaUf = (filial.uf ?? '').toUpperCase() === ufDest;
    const cfop = (dto.cfop ?? '').replace(/\D/g, '').slice(0, 4) || (mesmaUf ? '1202' : '2202');

    const serie = filial.nfeSerie;
    const numeroSeq = filial.nfeProximoNumero;
    const numeroNota = `${serie}/${String(numeroSeq).padStart(6, '0')}`;
    const valorTotal = retorno ? totalItens(itensDev) : Number(Number(orig.valor).toFixed(2));
    const payload = this.montarPayloadDevolucaoVenda(
      filial, pay ?? {}, itensDev, serie, numeroSeq, valorTotal, cfop, chaveRef, orig.numero, dto.naturezaOperacao, dto.observacoes,
      retorno ? (parcial ? 'parcial' : 'total') : 'anulacao',
    );

    if (dto.simular) {
      return {
        status: 'rascunho' as const,
        modo: retorno ? ('devolucao' as const) : ('anulacao' as const),
        parcial,
        numero: numeroNota,
        cfop,
        chaveReferenciada: chaveRef,
        notaOriginal: orig.numero,
        valorNotaOriginal: Number(orig.valor),
        destinatario: pay?.nome_destinatario ?? null,
        cnpjDestinatario: pay?.cnpj_destinatario ?? null,
        valorTotal,
        linhas: disponiveis,
        devolucoesAnteriores: anteriores.map((a) => a.numero),
        payloadPreview: payload,
        message: 'Rascunho — nada foi enviado à SEFAZ. Confira o CFOP, o destinatário e os tributos antes de emitir.',
      };
    }

    const token = this.tokenDaFilial(filial);
    const emissao = token
      ? await this.emitirFocusNfe(token, `NFEDEVVEN-${filial.id}-${serie}-${numeroSeq}`, payload, filial.nfeAmbiente, filial)
      : this.emitirSimulada();
    if (emissao.status === 'rejeitada') {
      return { status: 'rejeitada' as const, numero: numeroNota, motivo: emissao.motivo, provedor: emissao.provedor, payloadPreview: token ? undefined : payload };
    }

    const nota = await this.prisma.$transaction(async (tx) => {
      const criada = await tx.notaFiscal.create({
        data: {
          ...this.resumoFiscalPayload(payload),
          empresaId, filialId: filial.id, pedidoId: orig.pedidoId, tipo: 'devolucao_venda',
          notaRefId: orig.id, cfop,
          numero: numeroNota, serie, chave: emissao.chave, status: emissao.status, protocolo: emissao.protocolo,
          focusRef: emissao.ref ?? null, motivo: emissao.motivo,
          valor: new Prisma.Decimal(valorTotal.toFixed(2)), provedor: emissao.provedor, emitidaPor: usuario,
        },
      });
      await tx.filial.update({ where: { id: filial.id }, data: { nfeProximoNumero: numeroSeq + 1 } });
      // A cobrança da nota desfeita morre junto — mesma regra do cancelamento.
      // Parcela já paga NÃO some: isso é acerto de caixa, não de documento fiscal.
      // Devolução de mercadoria NÃO mexe na cobrança: o abatimento proporcional é
      // acerto do financeiro (não dá para adivinhar qual parcela reduzir).
      if (!retorno && dto.estornarTitulo !== false) {
        await tx.contaReceber.deleteMany({ where: { notaFiscalId: orig.id, pago: 0 } });
      }
      return criada;
    }, { maxWait: 15_000, timeout: 30_000 });
    return token ? nota : { ...nota, payloadPreview: payload };
  }

  /** Lê um campo simples do XML (primeira ocorrência dentro do trecho). */
  private xmlTag(trecho: string, tag: string): string | null {
    const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(trecho);
    return m ? m[1] : null;
  }

  /**
   * NF-e COMPLEMENTAR DE ICMS (finalidade 2).
   *
   * Usada quando a nota original destacou imposto A MENOS. O caso que motivou:
   * o frete não entrava na base de cálculo (LC 87/96, art. 13 §1º II "a"), e a
   * Consigaz precisava do complemento das NFs 2727 a 2735 para liberar o DIFAL.
   *
   * A complementar NÃO repete a mercadoria: leva valor de produto ZERO e
   * destaca só a DIFERENÇA de base e de imposto, referenciando a chave da
   * original. Os números saem do XML AUTORIZADO — não do cadastro interno, que
   * nessas notas antigas nem tem o payload gravado.
   */
  async emitirComplementoIcms(
    dto: { notaFiscalId: number; naturezaOperacao?: string; observacoes?: string; simular?: boolean },
    empresaId: number,
    usuario: string,
  ) {
    const orig = await this.prisma.notaFiscal.findUnique({ where: { id: dto.notaFiscalId } });
    if (!orig || orig.empresaId !== empresaId) throw new NotFoundException(`Nota ${dto.notaFiscalId} não encontrada.`);
    if (orig.status !== 'autorizada') throw new BadRequestException(`Só cabe complemento sobre nota autorizada — a ${orig.numero} está "${orig.status}".`);
    const chaveRef = digitos(orig.chave || '');
    if (chaveRef.length !== 44) throw new BadRequestException(`A ${orig.numero} está sem chave de acesso.`);
    const ja = await this.prisma.notaFiscal.findFirst({
      where: { notaRefId: orig.id, tipo: 'complemento_icms', status: { in: ['pendente', 'autorizada', 'simulada'] } },
      select: { numero: true },
    });
    if (ja) throw new ConflictException(`A ${orig.numero} já tem a complementar ${ja.numero}.`);

    const filial = orig.filialId ? await this.prisma.filial.findUnique({ where: { id: orig.filialId } }) : null;
    if (!filial) throw new NotFoundException('CNPJ emissor da nota original não encontrado.');
    const token = this.tokenDaFilial(filial);
    if (!token) throw new BadRequestException('Provedor Focus não configurado (sem token).');

    // ===== O XML autorizado é a fonte: é dele que saem base, alíquota e frete por item =====
    const arq = await this.baixarArquivosFocus(token, this.refDaNota(orig), filial.nfeAmbiente, 'xml');
    if (!arq.xml) throw new BadRequestException(`Não consegui baixar o XML da ${orig.numero} na Focus. Tente de novo em instantes.`);
    const xml = arq.xml.toString('utf8');

    const dest = /<dest>([\s\S]*?)<\/dest>/.exec(xml)?.[1] ?? '';
    const ender = /<enderDest>([\s\S]*?)<\/enderDest>/.exec(xml)?.[1] ?? '';
    const dets = [...xml.matchAll(/<det nItem="(\d+)">([\s\S]*?)<\/det>/g)];
    if (!dets.length) throw new BadRequestException(`O XML da ${orig.numero} não trouxe itens.`);

    const items: Array<Record<string, unknown>> = [];
    let baseTotal = 0;
    let icmsTotal = 0;
    for (const [, , bloco] of dets) {
      const t = (k: string) => this.xmlTag(bloco, k);
      const vFrete = Number(t('vFrete') ?? 0);
      const pICMS = Number(t('pICMS') ?? 0);
      if (!(vFrete > 0) || !(pICMS > 0)) continue; // item sem frete ou sem ICMS não gera complemento
      const baseItem = Number(vFrete.toFixed(2));
      const icmsItem = Number(((baseItem * pICMS) / 100).toFixed(2));
      baseTotal += baseItem;
      icmsTotal += icmsItem;
      items.push({
        numero_item: items.length + 1,
        codigo_produto: (t('cProd') ?? 'ITEM').slice(0, 60),
        descricao: (t('xProd') ?? '').slice(0, 120),
        cfop: t('CFOP') ?? orig.cfop ?? '6101',
        codigo_ncm: (t('NCM') ?? '').replace(/\D/g, '') || '00000000',
        unidade_comercial: t('uCom') ?? 'UN',
        quantidade_comercial: Number(t('qCom') ?? 1),
        valor_unitario_comercial: 0,
        unidade_tributavel: t('uTrib') ?? t('uCom') ?? 'UN',
        quantidade_tributavel: Number(t('qTrib') ?? t('qCom') ?? 1),
        valor_unitario_tributavel: 0,
        // Complementar de imposto: a mercadoria NÃO é refaturada.
        valor_bruto: 0,
        icms_origem: Number(t('orig') ?? 0),
        icms_situacao_tributaria: t('CST') ?? '00',
        icms_modalidade_base_calculo: Number(t('modBC') ?? 3),
        icms_base_calculo: baseItem,
        icms_aliquota: pICMS,
        icms_valor: icmsItem,
        pis_situacao_tributaria: '07',
        cofins_situacao_tributaria: '07',
      });
    }
    if (!items.length) throw new BadRequestException(`A ${orig.numero} não tem frete com ICMS a complementar.`);

    const serie = filial.nfeSerie;
    const numeroSeq = filial.nfeProximoNumero;
    const numeroNota = `${serie}/${String(numeroSeq).padStart(6, '0')}`;
    const ie = digitos(this.xmlTag(dest, 'IE') ?? '');
    const payload: Record<string, unknown> = {
      natureza_operacao: (dto.naturezaOperacao?.trim() || 'Complemento de ICMS').slice(0, 60),
      data_emissao: new Date().toISOString(),
      tipo_documento: 1, // saída
      finalidade_emissao: 2, // 2 = NF-e COMPLEMENTAR
      presenca_comprador: 9,
      modalidade_frete: 9,
      serie,
      numero: numeroSeq,
      cnpj_emitente: digitos(filial.cnpj),
      notas_referenciadas: [{ chave_nfe: chaveRef }],
      nome_destinatario: (this.xmlTag(dest, 'xNome') ?? '').slice(0, 60),
      cnpj_destinatario: digitos(this.xmlTag(dest, 'CNPJ') ?? ''),
      inscricao_estadual_destinatario: ie || null,
      indicador_inscricao_estadual_destinatario: ie ? 1 : 9,
      logradouro_destinatario: this.xmlTag(ender, 'xLgr'),
      numero_destinatario: this.xmlTag(ender, 'nro'),
      bairro_destinatario: this.xmlTag(ender, 'xBairro'),
      municipio_destinatario: this.xmlTag(ender, 'xMun'),
      uf_destinatario: this.xmlTag(ender, 'UF'),
      cep_destinatario: digitos(this.xmlTag(ender, 'CEP') ?? ''),
      valor_total: 0, // complemento de imposto não cobra mercadoria
      informacoes_adicionais_contribuinte: [
        `Complemento de ICMS referente a NF ${orig.numero}, chave ${chaveRef}.`,
        'Frete nao incluido na base de calculo do ICMS na nota de origem (LC 87/96, art. 13, par. 1o, II, "a").',
        `Base complementar R$ ${baseTotal.toFixed(2)} - ICMS complementar R$ ${icmsTotal.toFixed(2)}.`,
        dto.observacoes?.trim() ?? '',
      ].filter(Boolean).join(' ').slice(0, 5000),
      items,
    };

    const resumo = {
      notaOriginal: orig.numero,
      chaveReferenciada: chaveRef,
      destinatario: payload.nome_destinatario,
      baseComplementar: Number(baseTotal.toFixed(2)),
      icmsComplementar: Number(icmsTotal.toFixed(2)),
      itens: items.length,
    };
    if (dto.simular) {
      return { status: 'rascunho' as const, numero: numeroNota, ...resumo, payloadPreview: payload,
        message: 'Rascunho — nada foi enviado à SEFAZ. Confira a base e o imposto antes de emitir.' };
    }

    const emissao = await this.emitirFocusNfe(token, `NFECOMP-${filial.id}-${serie}-${numeroSeq}`, payload, filial.nfeAmbiente, filial);
    if (emissao.status === 'rejeitada') {
      return { status: 'rejeitada' as const, numero: numeroNota, motivo: emissao.motivo, provedor: emissao.provedor, ...resumo };
    }
    const nota = await this.prisma.$transaction(async (tx) => {
      const criada = await tx.notaFiscal.create({
        data: {
          ...this.resumoFiscalPayload(payload),
          empresaId, filialId: filial.id, pedidoId: orig.pedidoId, tipo: 'complemento_icms',
          notaRefId: orig.id, cfop: orig.cfop,
          numero: numeroNota, serie, chave: emissao.chave, status: emissao.status, protocolo: emissao.protocolo,
          focusRef: emissao.ref ?? null, motivo: emissao.motivo,
          // O "valor" da complementar é o imposto — não há mercadoria nova.
          valor: new Prisma.Decimal(icmsTotal.toFixed(2)), provedor: emissao.provedor, emitidaPor: usuario,
        },
      });
      await tx.filial.update({ where: { id: filial.id }, data: { nfeProximoNumero: numeroSeq + 1 } });
      return criada;
    }, { maxWait: 15_000, timeout: 30_000 });
    return { ...nota, ...resumo };
  }

  private montarPayloadDevolucaoVenda(
    emitente: Filial,
    orig: Record<string, unknown>,
    itensOrig: Array<Record<string, unknown>>,
    serie: string,
    numero: number,
    valorTotal: number,
    cfop: string,
    chaveRef: string,
    numeroOrig: string,
    natureza?: string,
    observacoes?: string,
    tipo: 'anulacao' | 'parcial' | 'total' = 'anulacao',
  ) {
    // Espelha item a item o que saiu na venda: mesmos valores, mesmos tributos.
    // Só o CFOP vira o de entrada — é isso que estorna o débito do ICMS.
    const items = itensOrig.map((it, idx) => ({ ...it, numero_item: idx + 1, cfop }));
    const copiaDest = [
      'nome_destinatario', 'cnpj_destinatario', 'cpf_destinatario', 'inscricao_estadual_destinatario',
      'indicador_inscricao_estadual_destinatario', 'logradouro_destinatario', 'numero_destinatario',
      'complemento_destinatario', 'bairro_destinatario', 'municipio_destinatario', 'uf_destinatario',
      'cep_destinatario', 'telefone_destinatario',
    ];
    const dest: Record<string, unknown> = {};
    for (const k of copiaDest) if (orig[k] != null) dest[k] = orig[k];

    return {
      natureza_operacao: (natureza?.trim() || 'Devolucao de venda').slice(0, 60),
      data_emissao: new Date().toISOString(),
      tipo_documento: 0, // 0 = ENTRADA (a mercadoria/operação volta para a empresa)
      finalidade_emissao: 4, // 4 = devolução de mercadoria
      presenca_comprador: 9,
      modalidade_frete: 9,
      serie,
      numero,
      cnpj_emitente: digitos(emitente.cnpj),
      // É a referência à NF de venda que fecha a anulação perante a SEFAZ.
      notas_referenciadas: [{ chave_nfe: chaveRef }],
      ...dest,
      valor_total: valorTotal,
      informacoes_adicionais_contribuinte: [
        tipo === 'anulacao'
          ? `Devolucao/anulacao da NF ${numeroOrig}, chave ${chaveRef}. Nota emitida com dados do destinatario incorretos; sera reemitida nos dados corretos.`
          : `Devolucao ${tipo === 'parcial' ? 'parcial ' : ''}de mercadoria referente a NF ${numeroOrig}, chave ${chaveRef}.`,
        observacoes?.trim() || '',
      ].filter(Boolean).join(' ').slice(0, 5000),
      items,
    };
  }

  private montarPayloadDevolucao(
    emitente: Filial,
    destinatario: Fornecedor,
    linhas: Array<{ item: { descricao: string; unidade: string }; quantidade: number; valorUnit: number; cst: string; origem: number; aliquota: number; ncm: string; codigo: string }>,
    serie: string,
    numero: number,
    valorTotal: number,
    cfop: string,
    chaveRef: string,
    entrada: { numero: string; serie: string | null },
    natureza?: string,
    observacoes?: string,
  ) {
    const regime = (emitente.regimeTributario ?? (emitente.crt === 1 ? 'simples' : 'lucro_presumido')) as string;
    const simples = regime === 'simples';
    const pisCofinsCst = simples ? '49' : (emitente.pisCofinsCst ?? '01');
    const docDest = digitos(destinatario.cnpjCpf || '');
    const ieDig = digitos(destinatario.inscricaoEstadual || '');
    const ieValida = ieDig.length >= 2 && ieDig.length <= 14;

    const items = linhas.map((l, idx) => {
      const bruto = Number((l.valorUnit * l.quantidade).toFixed(2));
      const icms = Number((bruto * l.aliquota / 100).toFixed(2));
      const item: Record<string, unknown> = {
        numero_item: idx + 1,
        codigo_produto: (l.codigo || `ITEM${idx + 1}`).slice(0, 60),
        descricao: l.item.descricao.slice(0, 120),
        cfop,
        codigo_ncm: l.ncm || '00000000',
        unidade_comercial: l.item.unidade,
        quantidade_comercial: l.quantidade,
        valor_unitario_comercial: l.valorUnit,
        unidade_tributavel: l.item.unidade,
        quantidade_tributavel: l.quantidade,
        valor_unitario_tributavel: l.valorUnit,
        valor_bruto: bruto,
        // Origem vai SEPARADA da CST — o "100" da DANFE é origem 1 + CST 00.
        icms_origem: l.origem,
        icms_situacao_tributaria: l.cst,
        pis_situacao_tributaria: pisCofinsCst,
        cofins_situacao_tributaria: pisCofinsCst,
      };
      // Espelha o ICMS da entrada. Alíquota zero = item que entrou sem destaque.
      if (l.aliquota > 0) {
        item.icms_modalidade_base_calculo = 3;
        item.icms_base_calculo = bruto;
        item.icms_aliquota = l.aliquota;
        item.icms_valor = icms;
      }
      return item;
    });

    return {
      natureza_operacao: (natureza?.trim() || 'Devolucao de compra').slice(0, 60),
      data_emissao: new Date().toISOString(),
      tipo_documento: 1, // saída
      finalidade_emissao: 4, // 4 = devolução de mercadoria
      presenca_comprador: 9,
      modalidade_frete: 9,
      serie,
      numero,
      cnpj_emitente: digitos(emitente.cnpj),
      // É a referência à NF original que fecha a devolução para o fornecedor.
      notas_referenciadas: [{ chave_nfe: chaveRef }],
      nome_destinatario: (destinatario.nome || '').trim().slice(0, 60),
      cnpj_destinatario: docDest,
      inscricao_estadual_destinatario: ieValida ? ieDig : null,
      indicador_inscricao_estadual_destinatario: ieValida ? 1 : 9,
      logradouro_destinatario: destinatario.logradouro,
      numero_destinatario: destinatario.numeroEndereco,
      bairro_destinatario: destinatario.bairro,
      municipio_destinatario: destinatario.municipio,
      uf_destinatario: destinatario.uf,
      cep_destinatario: digitos(destinatario.cep),
      valor_total: valorTotal,
      informacoes_adicionais_contribuinte: [
        `Devolucao de mercadoria referente a NF ${entrada.numero}${entrada.serie ? '/' + entrada.serie : ''}, chave ${chaveRef}.`,
        observacoes?.trim() || '',
      ].filter(Boolean).join(' ').slice(0, 5000),
      items,
    };
  }

  private montarPayloadRemessa(
    emitente: Filial,
    faccao: Fornecedor,
    itens: Array<{ numero_item: number; codigo_produto: string; descricao: string; ncm: string; unidade: string; quantidade: number; valorUnit: number; origem: number }>,
    serie: string,
    numero: number,
    valorTotal: number,
    controle: string,
    cBenef?: string,
  ) {
    const mesmaUf = (emitente.uf ?? '').toUpperCase() === (faccao.uf ?? '').toUpperCase();
    const cfop = mesmaUf ? '5901' : '6901';
    const regime = (emitente.regimeTributario ?? (emitente.crt === 1 ? 'simples' : 'lucro_presumido')) as string;
    const simples = regime === 'simples';
    const docDest = digitos(faccao.cnpjCpf || '');
    const ieDig = digitos(faccao.inscricaoEstadual || '');
    const ieValida = ieDig.length >= 2 && ieDig.length <= 14;
    const items = itens.map((it) => {
      const bruto = Number((it.valorUnit * it.quantidade).toFixed(2));
      const item: Record<string, unknown> = {
        numero_item: it.numero_item,
        codigo_produto: it.codigo_produto,
        descricao: it.descricao,
        cfop,
        codigo_ncm: it.ncm,
        unidade_comercial: it.unidade,
        quantidade_comercial: it.quantidade,
        valor_unitario_comercial: it.valorUnit,
        unidade_tributavel: it.unidade,
        quantidade_tributavel: it.quantidade,
        valor_unitario_tributavel: it.valorUnit,
        valor_bruto: bruto,
        icms_origem: it.origem,
      };
      if (simples) {
        item.icms_situacao_tributaria = '090'; // CSOSN — remessa (Simples)
      } else {
        item.icms_situacao_tributaria = '50'; // CST 50 = suspensão
        item.icms_modalidade_base_calculo = 3;
        item.icms_aliquota = 0;
        item.icms_base_calculo = 0;
        item.icms_valor = 0;
      }
      // PIS/COFINS sem incidência (remessa não é faturamento).
      item.pis_situacao_tributaria = simples ? '49' : '08';
      item.cofins_situacao_tributaria = simples ? '49' : '08';
      // cBenef: código de benefício fiscal EXIGIDO por algumas UFs (ex.: SP) quando a
      // CST/CSOSN carrega benefício (suspensão do ICMS na remessa). NÃO é gerado pelo
      // sistema — é o código informado pelo contador; só entra se preenchido.
      if (cBenef) item.codigo_beneficio_fiscal = cBenef;
      return item;
    });
    return {
      natureza_operacao: 'Remessa para industrializacao por conta e ordem',
      data_emissao: new Date().toISOString(),
      tipo_documento: 1,
      finalidade_emissao: 1,
      presenca_comprador: 9,
      modalidade_frete: 9,
      serie,
      numero,
      cnpj_emitente: digitos(emitente.cnpj),
      nome_destinatario: (faccao.nome || '').trim().slice(0, 60),
      cnpj_destinatario: docDest,
      inscricao_estadual_destinatario: ieValida ? ieDig : null,
      indicador_inscricao_estadual_destinatario: ieValida ? 1 : 9,
      logradouro_destinatario: faccao.logradouro,
      numero_destinatario: faccao.numeroEndereco,
      bairro_destinatario: faccao.bairro,
      municipio_destinatario: faccao.municipio,
      uf_destinatario: faccao.uf,
      cep_destinatario: digitos(faccao.cep),
      valor_total: Number(valorTotal.toFixed(2)),
      informacoes_adicionais_contribuinte: `Remessa para industrializacao - controle ${controle}. ICMS suspenso conforme RICMS. Retorno previsto em ate 180 dias.`.slice(0, 5000),
      items,
    };
  }

  private async montarPayload(
    emitente: Filial,
    cliente: Cliente,
    exp: { pecas: number; volumes?: number; transportadora?: string | null; caixas?: unknown },
    itens: Array<{ descricao: string; quantidade: number; valorUnit: Prisma.Decimal; produtoId: number | null; ncm?: string | null; tam?: string | null }>,
    serie: string,
    numero: number,
    valorTotal: Prisma.Decimal,
    infoAdicional?: string,
    extra?: { volumes?: number; especie?: string; pesoLiquido?: number; pesoBruto?: number; frete?: number; valorFrete?: number; bonificacao?: boolean; cfopOverride?: string; semImpostos?: boolean; placa?: string; transportadora?: { nome: string; cnpjCpf?: string | null; inscricaoEstadual?: string | null; logradouro?: string | null; municipio?: string | null; uf?: string | null; placaVeiculo?: string | null; ufVeiculo?: string | null; rntc?: string | null }; duplicatas?: Array<{ numero: string; data_vencimento: string; valor: number }> },
  ) {
    const produtos = await this.prisma.produto.findMany({
      where: { id: { in: itens.map((i) => i.produtoId).filter((x): x is number => !!x) } },
    });
    const mapa = new Map(produtos.map((p) => [p.id, p]));
    const docDest = digitos(cliente.cnpjCpf);
    const mesmaUf = (emitente.uf ?? '').toUpperCase() === (cliente.uf ?? '').toUpperCase();

    // ===== Regime tributário DA EMPRESA emissora (parametrizado por CNPJ) =====
    const regime = (emitente.regimeTributario ?? (emitente.crt === 1 ? 'simples' : 'lucro_presumido')) as string;
    const simples = regime === 'simples';
    const pisAliqEmp = emitente.pisAliquota != null ? Number(emitente.pisAliquota) : (regime === 'lucro_real' ? 1.65 : 0.65);
    const cofinsAliqEmp = emitente.cofinsAliquota != null ? Number(emitente.cofinsAliquota) : (regime === 'lucro_real' ? 7.6 : 3);
    const pisCofinsCstEmp = simples ? '49' : (emitente.pisCofinsCst ?? '01');
    const icmsInternoEmp = emitente.icmsInterno != null ? Number(emitente.icmsInterno) : 18;
    const csosnEmp = emitente.csosn ?? '102';
    const icmsCstEmp = emitente.icmsCstPadrao ?? '00';
    // ICMS interestadual (origem SP, Res. Senado 22/89): Sul/Sudeste exceto ES = 12%, demais = 7%.
    const ufDest = (cliente.uf ?? '').toUpperCase();
    const aliqIcmsOperacao = mesmaUf ? icmsInternoEmp : (['MG', 'RJ', 'PR', 'SC', 'RS'].includes(ufDest) ? 12 : 7);

    // ===== Reforma Tributária (IBS/CBS) — período de transição 2026 =====
    const reformaAtiva = emitente.reformaAtiva !== false;
    const cbsAliq = emitente.cbsAliquota != null ? Number(emitente.cbsAliquota) : 0.9;
    const ibsUfAliq = emitente.ibsUfAliquota != null ? Number(emitente.ibsUfAliquota) : 0.1;
    const ibsMunAliq = emitente.ibsMunAliquota != null ? Number(emitente.ibsMunAliquota) : 0;
    const ibsCbsCst = emitente.ibsCbsCst ?? '000';
    const ibsCbsClassTrib = emitente.ibsCbsClassTrib ?? '000001';

    // Frete rateado por item (a SEFAZ exige que o vFrete total = soma do frete dos itens).
    const vFreteTotal = Number(extra?.valorFrete ?? 0);
    const fretePorItem: number[] = [];
    if (vFreteTotal > 0) {
      const brutos = itens.map((it) => Number(it.valorUnit.mul(it.quantidade).toFixed(2)));
      const somaBrutos = brutos.reduce((a, b) => a + b, 0) || 1;
      let acumulado = 0;
      for (let i = 0; i < brutos.length; i++) {
        if (i < brutos.length - 1) { const f = Number(((vFreteTotal * brutos[i]) / somaBrutos).toFixed(2)); fretePorItem.push(f); acumulado += f; }
        else { fretePorItem.push(Number((vFreteTotal - acumulado).toFixed(2))); }
      }
    }

    const items = itens.map((it, idx) => {
      const p = it.produtoId ? mapa.get(it.produtoId) : undefined;
      const bruto = it.valorUnit.mul(it.quantidade);
      const unidade = p?.unidadeComercial ?? 'UN';
      const valorUnit = Number(it.valorUnit.toFixed(2));
      // vProd do item = SÓ a mercadoria (é o que vai no totalizador vProd da NF-e).
      const valorProdutoItem = Number(bruto.toFixed(2));
      /**
       * BASE DO ICMS = mercadoria + FRETE rateado.
       *
       * O frete cobrado do destinatário integra a base de cálculo do ICMS
       * (LC 87/96, art. 13 §1º II "a"). Até out/2026 o sistema punha o frete só
       * no total da nota e deixava a vBC com o valor dos produtos — a Consigaz
       * cobrou o complemento das NFs 2727 a 2735 por causa disso, porque trava a
       * liberação do DIFAL deles.
       */
      const freteItem = Number(fretePorItem[idx] ?? 0);
      const baseItem = Number((valorProdutoItem + freteItem).toFixed(2));
      // Código do CLIENTE por tamanho (ex.: VIVARA): vai no cProd da linha daquele TAM
      // e também na descrição (xProd, respeitando o limite de 120). Sem código → mantém o nosso.
      const codsTam = (p?.codigosPorTamanho && typeof p.codigosPorTamanho === 'object') ? (p.codigosPorTamanho as Record<string, string>) : null;
      const codCliente = (it.tam && codsTam) ? String(codsTam[String(it.tam).toUpperCase()] ?? codsTam[String(it.tam)] ?? '').trim() : '';
      let descricao = it.descricao;
      if (codCliente) { const suf = ` · Cod ${codCliente}`; descricao = descricao.slice(0, Math.max(0, 120 - suf.length)) + suf; }
      const item: Record<string, unknown> = {
        numero_item: idx + 1,
        codigo_produto: (codCliente || p?.codigo || String(it.produtoId ?? idx + 1)).slice(0, 60),
        descricao,
        cfop: extra?.cfopOverride ? this.ajustarCfop(extra.cfopOverride, mesmaUf) : (extra?.bonificacao ? (mesmaUf ? '5910' : '6910') : this.ajustarCfop(p?.cfop ?? '5101', mesmaUf)),
        // NCM: a Focus/SEFAZ espera o campo "codigo_ncm" (8 dígitos). Prioriza o
        // NCM informado no item (avulso, sem produto cadastrado), depois o do produto.
        codigo_ncm: (it.ncm ?? p?.ncm ?? '').replace(/\D/g, '') || '00000000',
        unidade_comercial: unidade,
        quantidade_comercial: it.quantidade,
        valor_unitario_comercial: valorUnit,
        unidade_tributavel: unidade,
        quantidade_tributavel: it.quantidade,
        valor_unitario_tributavel: valorUnit,
        valor_bruto: valorProdutoItem,
        icms_origem: p?.origem ?? 0,
        // Frete rateado deste item — compõe o total da nota (vNF = produtos + frete).
        ...(fretePorItem[idx] && fretePorItem[idx] > 0 ? { valor_frete: fretePorItem[idx], compoe_valor_total: 1 } : {}),
      };
      if (extra?.semImpostos) {
        // Remessa de venda para entrega futura: a mercadoria já foi tributada na NF de
        // faturamento. Aqui é só a movimentação física — SEM novo ICMS/PIS/COFINS.
        if (simples) {
          item.icms_situacao_tributaria = '400'; // não tributada pelo Simples Nacional
          item.pis_situacao_tributaria = '49';
          item.cofins_situacao_tributaria = '49';
        } else {
          item.icms_situacao_tributaria = '41'; // Não tributada
          item.pis_situacao_tributaria = '08';   // sem incidência da contribuição
          item.cofins_situacao_tributaria = '08';
        }
      } else if (extra?.bonificacao) {
        // Remessa em BONIFICAÇÃO/doação (CFOP 5910/6910): ICMS NÃO INCIDÊNCIA (CST 41)
        // + cBenef informado pelo contador. Sem ICMS destacado; PIS/COFINS sem incidência.
        item.icms_situacao_tributaria = simples ? '400' : '41';
        item.pis_situacao_tributaria = simples ? '49' : '08';
        item.cofins_situacao_tributaria = simples ? '49' : '08';
        const cBenefBonif = (emitente.cBenefBonificacao ?? '').trim().toUpperCase().slice(0, 10);
        if (cBenefBonif) item.codigo_beneficio_fiscal = cBenefBonif;
      } else if (simples) {
        // Simples Nacional: ICMS SEMPRE por CSOSN (101/102/.../900) + PIS/COFINS CST 49.
        // Se o produto tiver um CST de REGIME NORMAL cadastrado por engano (ex.: '00'),
        // ignora e usa o CSOSN da empresa — senão o provedor monta o grupo ICMS00 (gera
        // vBC sem modBC) e a SEFAZ rejeita ("vBC não esperado, esperado modBC").
        const CSOSN_VALIDOS = ['101', '102', '103', '201', '202', '203', '300', '400', '500', '900'];
        const cstProd = (p?.icmsCst ?? '').trim();
        item.icms_situacao_tributaria = CSOSN_VALIDOS.includes(cstProd) ? cstProd : csosnEmp;
        item.pis_situacao_tributaria = pisCofinsCstEmp;
        item.cofins_situacao_tributaria = pisCofinsCstEmp;
      } else {
        // Regime Normal (Lucro Real/Presumido): ICMS destacado + PIS/COFINS por alíquota.
        const cstIcms = p?.icmsCst ?? icmsCstEmp;
        const tributado = ['00', '10', '20', '70', '90'].includes(cstIcms);
        item.icms_situacao_tributaria = cstIcms;
        item.icms_modalidade_base_calculo = 3; // valor da operação
        item.icms_aliquota = aliqIcmsOperacao;
        item.icms_base_calculo = tributado ? baseItem : 0;
        item.icms_valor = tributado ? Number((baseItem * aliqIcmsOperacao / 100).toFixed(2)) : 0;
        item.pis_situacao_tributaria = p?.pisCst ?? pisCofinsCstEmp;
        item.cofins_situacao_tributaria = p?.cofinsCst ?? pisCofinsCstEmp;
        item.pis_aliquota_porcentual = pisAliqEmp;
        item.cofins_aliquota_porcentual = cofinsAliqEmp;
        // Exclusão do ICMS da base do PIS/COFINS (STF, "tese do século", Tema 69).
        // A base passa a ser o valor da operação MENOS o ICMS destacado.
        const baseSemIcms = Number((baseItem - (Number(item.icms_valor) || 0)).toFixed(2));
        if (['01', '02'].includes(String(item.pis_situacao_tributaria))) {
          item.pis_base_calculo = baseSemIcms;
          item.pis_valor = Number((baseSemIcms * pisAliqEmp / 100).toFixed(2));
        }
        if (['01', '02'].includes(String(item.cofins_situacao_tributaria))) {
          item.cofins_base_calculo = baseSemIcms;
          item.cofins_valor = Number((baseSemIcms * cofinsAliqEmp / 100).toFixed(2));
        }
      }

      // ===== Grupo IBS/CBS (Reforma Tributária) — transição 2026: CBS 0,9% e IBS 0,1% =====
      // Na remessa de entrega futura o fato gerador (venda) já ocorreu no faturamento → sem IBS/CBS aqui.
      // Na bonificação (não incidência) também não há IBS/CBS destacado.
      if (reformaAtiva && !extra?.semImpostos && !extra?.bonificacao) {
        const bcIbsCbs = baseItem;
        const vCbs = Number((bcIbsCbs * cbsAliq / 100).toFixed(2));
        const vIbsUf = Number((bcIbsCbs * ibsUfAliq / 100).toFixed(2));
        const vIbsMun = Number((bcIbsCbs * ibsMunAliq / 100).toFixed(2));
        item.ibs_cbs_situacao_tributaria = ibsCbsCst;
        item.ibs_cbs_classificacao_tributaria = ibsCbsClassTrib;
        item.ibs_cbs_base_calculo = bcIbsCbs;
        item.cbs_aliquota = cbsAliq;
        item.cbs_valor = vCbs;
        item.ibs_uf_aliquota = ibsUfAliq;
        item.ibs_uf_valor = vIbsUf;
        item.ibs_mun_aliquota = ibsMunAliq;
        item.ibs_mun_valor = vIbsMun;
        item.ibs_valor_total = Number((vIbsUf + vIbsMun).toFixed(2));
      }
      return item;
    });

    // Peso bruto/líquido estimado: total de peças × peso médio por peça (config. por empresa).
    const pesoMedio = emitente.pesoMedioPeca != null ? Number(emitente.pesoMedioPeca) : 0.3;
    const totalPecasNf = itens.reduce((s, it) => s + Number(it.quantidade), 0);
    const pesoBrutoNf = Number((totalPecasNf * pesoMedio).toFixed(3));

    // Volumes/peso: prioridade p/ o que foi INFORMADO na hora de emitir; senão usa as
    // CAIXAS montadas (peso real pesado); senão estima pelo peso médio.
    const caixasArr = Array.isArray(exp.caixas) ? (exp.caixas as Array<{ peso?: number | null }>) : [];
    const pesoCaixas = caixasArr.reduce((s, c) => s + (Number(c?.peso) || 0), 0);
    const pesoBase = pesoCaixas > 0 ? Number(pesoCaixas.toFixed(3)) : pesoBrutoNf;
    const pesoBrutoInf = extra?.pesoBruto != null && extra.pesoBruto > 0 ? Number(extra.pesoBruto.toFixed(3)) : null;
    const pesoLiqInf = extra?.pesoLiquido != null && extra.pesoLiquido > 0 ? Number(extra.pesoLiquido.toFixed(3)) : null;
    const pesoBrutoNota = pesoBrutoInf ?? pesoLiqInf ?? pesoBase;
    const pesoLiqNota = pesoLiqInf ?? pesoBrutoInf ?? pesoBase;
    const especieNota = (extra?.especie || '').toString().trim() || 'Caixa';
    const volumesNota = extra?.volumes || caixasArr.length || exp.volumes || 1;
    const tr = extra?.transportadora;
    const transportadoraNome = (tr?.nome || exp.transportadora || '').toString().trim();
    const modalidadeFrete = extra?.frete != null ? extra.frete : (transportadoraNome ? 0 : 9);
    const trDoc = tr?.cnpjCpf ? digitos(tr.cnpjCpf) : '';
    const placaVeic = (extra?.placa || tr?.placaVeiculo || '').toString().trim().replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    // Nomes de campo da Focus NFe: <atributo>_transportador (mesmo padrão de valor_frete).
    // Antes estavam invertidos (transportador_nome) e a Focus ignorava → transportador vazio no DANFE.
    const transportadorBloco: Record<string, unknown> = transportadoraNome
      ? {
          nome_transportador: transportadoraNome.slice(0, 60),
          ...(trDoc ? (trDoc.length === 11 ? { cpf_transportador: trDoc } : { cnpj_transportador: trDoc }) : {}),
          ...(tr?.inscricaoEstadual ? { inscricao_estadual_transportador: tr.inscricaoEstadual } : {}),
          ...(tr?.logradouro ? { endereco_transportador: tr.logradouro } : {}),
          ...(tr?.municipio ? { municipio_transportador: tr.municipio } : {}),
          ...(tr?.uf ? { uf_transportador: (tr.uf || '').toUpperCase() } : {}),
          // Grupo do VEÍCULO é tudo-ou-nada: só entra quando há PLACA (senão a SEFAZ exige a placa).
          ...(placaVeic ? {
            placa_veiculo: placaVeic,
            ...((tr?.ufVeiculo || tr?.uf) ? { uf_veiculo: ((tr?.ufVeiculo || tr?.uf) || '').toUpperCase() } : {}),
            ...(tr?.rntc ? { rntc: tr.rntc } : {}),
          } : {}),
        }
      : {};

    return {
      natureza_operacao: extra?.bonificacao ? 'Remessa em bonificacao, doacao ou brinde' : 'Venda de mercadoria',
      data_emissao: new Date().toISOString(),
      tipo_documento: 1, // 1 = saída
      finalidade_emissao: 1, // 1 = normal
      presenca_comprador: 9,
      modalidade_frete: modalidadeFrete, // 0=emitente(CIF) 1=destinatário(FOB) 9=sem frete
      ...(extra?.valorFrete && extra.valorFrete > 0 ? { valor_frete: Number(extra.valorFrete.toFixed(2)) } : {}),
      ...transportadorBloco,
      serie,
      numero,
      // Emitente (dados também configurados no painel do provedor)
      cnpj_emitente: digitos(emitente.cnpj),
      // Destinatário — nome (60 car.), documento, IE/indicador e endereço. A regra
      // (inclusive a da IE: a tag só vai para CONTRIBUINTE; condomínio com IE só
      // para energia no mercado livre continua "não contribuinte") mora em
      // reenviar.ts porque o REENVIO de nota rejeitada precisa aplicar a mesma.
      ...camposDestinatario(cliente),
      valor_total: Number(valorTotal.toFixed(2)),
      // Volume e peso no DANFE (Focus espera um ARRAY "volumes"; sem isso a caixa/peso não sai).
      volumes: [
        {
          quantidade: volumesNota,
          especie: especieNota,
          peso_liquido: pesoLiqNota,
          peso_bruto: pesoBrutoNota,
        },
      ],
      ...(extra?.duplicatas && extra.duplicatas.length
        ? {
            // Grupo de cobrança (fatura + duplicatas) — leva o vencimento p/ o cliente.
            fatura_numero: String(numero),
            fatura_valor_original: Number(valorTotal.toFixed(2)),
            fatura_valor_liquido: Number(valorTotal.toFixed(2)),
            duplicatas: extra.duplicatas,
          }
        : {}),
      ...(infoAdicional ? { informacoes_adicionais_contribuinte: infoAdicional.slice(0, 5000) } : {}),
      items,
    };
  }

  /**
   * Token Focus da filial escolhido pelo AMBIENTE (cada CNPJ tem token próprio na Focus):
   * produção → focusTokenProd; homologação → focusTokenHomolog; senão o genérico/global.
   */
  private tokenDaFilial(filial: { nfeAmbiente?: string | null; focusToken?: string | null; focusTokenHomolog?: string | null; focusTokenProd?: string | null } | null): string | undefined {
    const amb = filial?.nfeAmbiente || this.config.get<string>('NFE_AMBIENTE');
    const perAmb = amb === 'producao' ? filial?.focusTokenProd : filial?.focusTokenHomolog;
    return perAmb || filial?.focusToken || this.config.get<string>('FOCUS_NFE_TOKEN') || undefined;
  }

  /**
   * Host da API Focus por ambiente (produção usa api.; homologação usa homologacao.).
   * `amb` (ambiente da filial) sobrepõe o NFE_AMBIENTE global quando informado.
   */
  private focusHost(amb?: string | null): string {
    const ambiente = amb || this.config.get<string>('NFE_AMBIENTE');
    return ambiente === 'producao' ? 'api.focusnfe.com.br' : 'homologacao.focusnfe.com.br';
  }

  /**
   * Ordem de ambientes a tentar numa LEITURA (consulta/download). O ambiente da
   * filial pode divergir do NFE_AMBIENTE global; a nota só existe no host onde foi
   * emitida, então tentamos o configurado primeiro e o oposto como fallback. Isso
   * evita notas presas em "pendente" só porque a consulta bateu no host errado.
   */
  private ambientesParaLeitura(amb?: string | null): Array<'producao' | 'homologacao'> {
    const primeiro = this.focusHost(amb) === 'api.focusnfe.com.br' ? 'producao' : 'homologacao';
    const oposto = primeiro === 'producao' ? 'homologacao' : 'producao';
    return [primeiro, oposto];
  }

  // ===== Provedores =====
  private async emitirFocusNfe(token: string, ref: string, payload: unknown, amb?: string | null, filial?: { id: number; reemissaoSeq?: number | null }) {
    // Sufixo de tentativa: a mesma nota, quando REJEITADA de forma síncrona (ex.: erro de
    // schema), é reenviada com uma referência NOVA (-rN) para o Focus REPROCESSAR em vez de
    // devolver a rejeição em cache. Em sucesso/pendente a referência é estável (mesmo N),
    // preservando a recuperação de nota "já processada" — sem risco de duplicar.
    const refFinal = ref + (filial ? `-r${filial.reemissaoSeq ?? 0}` : '');
    const url = `https://${this.focusHost(amb)}/v2/nfe?ref=${encodeURIComponent(refFinal)}`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(token + ':').toString('base64'),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.status === 202 || res.ok) {
        return {
          chave: (body['chave_nfe'] as string) ?? null,
          status: 'pendente' as const,
          protocolo: (body['protocolo'] as string) ?? null,
          motivo: 'Enviada ao provedor; aguardando autorização da SEFAZ.',
          provedor: 'focusnfe',
          ref: refFinal,
        };
      }
      // Referência já processada: a nota JÁ existe na Focus (talvez autorizada num
      // envio anterior que não foi gravado aqui). Consulta e RECUPERA o status real
      // em vez de rejeitar — evita "corrija e reemita" numa nota que já saiu.
      const jaProcessada = body['codigo'] === 'already_processed' || /já foi (autorizada|processada|enviada)/i.test(String(body['mensagem'] ?? ''));
      if (res.status === 422 && jaProcessada) {
        const c = await this.consultarFocus(token, refFinal, amb);
        const mapa: Record<string, 'pendente' | 'autorizada' | 'rejeitada'> = {
          autorizado: 'autorizada', processando_autorizacao: 'pendente',
          erro_autorizacao: 'rejeitada', denegado: 'rejeitada', cancelado: 'rejeitada',
        };
        const st = mapa[c.status] ?? 'pendente';
        return {
          chave: c.chave,
          status: st,
          protocolo: c.protocolo,
          motivo: st === 'autorizada' ? 'Nota já estava autorizada na SEFAZ — recuperada automaticamente.' : c.motivo,
          provedor: 'focusnfe',
          ref: refFinal,
        };
      }
      // Rejeição síncrona: avança o salt da referência p/ a PRÓXIMA tentativa reprocessar
      // (não fica presa na rejeição em cache do Focus para a mesma referência).
      if (filial) {
        await this.prisma.filial.update({ where: { id: filial.id }, data: { reemissaoSeq: { increment: 1 } } }).catch(() => undefined);
      }
      return {
        chave: null,
        status: 'rejeitada' as const,
        protocolo: null,
        motivo: `Focus NFe HTTP ${res.status}: ${JSON.stringify(body).slice(0, 400)}`,
        provedor: 'focusnfe',
      };
    } catch (err) {
      this.logger.error(`Falha na Focus NFe: ${String(err)}`);
      return {
        chave: null,
        status: 'rejeitada' as const,
        protocolo: null,
        motivo: `Erro de comunicação com o provedor: ${String(err)}`,
        provedor: 'focusnfe',
      };
    }
  }

  private emitirSimulada() {
    return {
      chave: this.gerarChaveSimulada(),
      status: 'simulada' as const,
      protocolo: `SIM${Date.now()}`,
      motivo: 'NF-e SIMULADA (sem valor fiscal). Configure FOCUS_NFE_TOKEN + certificado A1 para emitir de verdade.',
      provedor: 'simulado',
      ref: null as string | null,
    };
  }

  private gerarChaveSimulada(): string {
    const agora = new Date();
    const aamm = String(agora.getFullYear()).slice(2) + String(agora.getMonth() + 1).padStart(2, '0');
    let chave = '35' + aamm + '00000000000000' + '55' + '001';
    while (chave.length < 44) chave += String(Math.floor(Math.random() * 10));
    return chave.slice(0, 44);
  }
}
