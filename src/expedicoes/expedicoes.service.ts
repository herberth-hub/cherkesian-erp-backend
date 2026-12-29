import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { Expedicao, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { garantirItensDaExpedicao, gravarRetrato, logRetrato, mensagemPendencias, residualDoItem, resolverItensDaExpedicao, ItemExpedicao } from './itens-expedicao';
import { BancosService } from '../bancos/bancos.service';
import { ArquivosService } from '../arquivos/arquivos.service';
import { CreateExpedicaoDto } from './dto/create-expedicao.dto';
import { CreateExpedicaoAvulsaDto } from './dto/create-expedicao-avulsa.dto';
import { montarOrdens, OrdemExpedicao } from './ordens-expedicao';
import { garantirExpedicaoDoPedido } from './expedicao-unica';
import { casarLinhaDaPeca } from './casar-linha';
import { LinhaConjunto, PecaConjunto, linhaQueMudou, montarConjuntos } from './conjuntos';
import { calcularFaltas, FaltaEstoque } from './falta-estoque';
import { CANAL_MOTORISTA, EntregaMotorista, HORAS_PARA_TROCAR_FOTO, ehEntregaDoMotorista, montarEntregas, podeTrocarFoto } from './entregas-motorista';
import { proximoSequencial } from '../common/utils/codigo.util';
import { planoCobranca } from '../common/utils/vencimentos.util';

// bwip-js gera QR Code e código de barras (Code128) como PNG.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const bwipjs = require('bwip-js') as { toBuffer: (opts: Record<string, unknown>) => Promise<Buffer> };

type CaixaLinha = { descricao: string; cor?: string | null; tamanho?: string | null; qtd: number };

/** Quem pede a expedição pela tela — e a senha, quando o item não tem OP. */
export type LiberacaoSemOp = { usuario: string; senha?: string; ip?: string };
export type PendenciaSemOp = { pedidoItemId: number; codigo: string | null; descricao: string; falta: number };

// Limite de peças por VOLUME MASTER: fardo = 100, caixa = 50.
export const LIMITE_VOLUME: Record<string, number> = { caixa: 50, fardo: 100 };
const normTipoVolume = (t?: string | null) => (String(t ?? '').toLowerCase() === 'fardo' ? 'fardo' : 'caixa');
const limiteDoVolume = (tipo?: string | null) => LIMITE_VOLUME[normTipoVolume(tipo)];

@Injectable()
export class ExpedicoesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bancos: BancosService,
    private readonly arquivos: ArquivosService,
  ) {}

  /**
   * Código de rastreio DO TRANSPORTADOR (Correios, Jadlog, Zenatur...).
   *
   * Separado do `rastreio` interno, que o sistema gera na criação da expedição:
   * são coisas diferentes, e misturar faria o cliente receber um código que não
   * existe na transportadora.
   *
   * Pode ser informado a QUALQUER momento, inclusive em expedição já despachada —
   * na prática o código quase sempre chega depois que o volume sai. Vazio limpa o
   * campo (serve para corrigir um código digitado errado).
   */
  async definirRastreio(id: number, empresaId: number, usuario: string, codigoRaw?: string, transportadora?: string) {
    const exp = await this.getExp(id, empresaId);
    const codigo = String(codigoRaw ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
    if (codigo.length > 80) throw new BadRequestException('Código de rastreio muito longo (máx. 80 caracteres).');
    const canal = String(transportadora ?? '').trim();

    const atual = await this.prisma.expedicao.update({
      where: { id },
      data: {
        rastreioTransp: codigo || null,
        rastreioEm: codigo ? new Date() : null,
        rastreioPor: codigo ? usuario : null,
        ...(canal ? { transportadora: canal } : {}),
      },
      select: { numero: true, rastreioTransp: true, transportadora: true, rastreioEm: true },
    });

    await this.prisma.log.create({
      data: {
        usuario,
        acao: codigo ? 'expedicao.rastreio.definido' : 'expedicao.rastreio.limpo',
        detalhe: `${exp.numero}${codigo ? `: ${codigo}` : ': código removido'}${canal ? ` · ${canal}` : ''}`,
        entidade: 'Expedicao', entidadeId: String(id),
      },
    }).catch(() => undefined);

    return {
      expedicao: atual.numero,
      rastreio: atual.rastreioTransp,
      transportadora: atual.transportadora,
      url: ExpedicoesService.urlRastreio(atual.rastreioTransp, atual.transportadora),
      mensagem: codigo
        ? `Rastreio ${codigo} gravado em ${atual.numero}.`
        : `Código de rastreio removido de ${atual.numero}.`,
    };
  }

  /**
   * Link de acompanhamento, quando dá para saber a transportadora pelo formato do
   * código ou pelo canal. Fora dos casos conhecidos devolve null — melhor nenhum
   * link do que mandar o cliente para o site errado.
   */
  static urlRastreio(codigo?: string | null, transportadora?: string | null): string | null {
    const c = String(codigo ?? '').trim().toUpperCase();
    if (!c) return null;
    const t = String(transportadora ?? '').toUpperCase();
    // Correios: 2 letras + 9 dígitos + 2 letras (ex.: AA123456789BR).
    if (/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(c) || /CORREIO|SEDEX|PAC/.test(t)) {
      return `https://rastreamento.correios.com.br/app/index.php?objeto=${encodeURIComponent(c)}`;
    }
    if (/JADLOG/.test(t)) return `https://www.jadlog.com.br/siteInstitucional/tracking.jad?cte=${encodeURIComponent(c)}`;
    return null;
  }

  /**
   * Lança a CONTA A RECEBER de uma expedição que saiu SEM NF.
   *
   * O título nascia junto com a NF-e. Quem despacha sem nota — e o sistema
   * permite — entregava a mercadoria e não deixava cobrança nenhuma: 5
   * expedições estavam assim, R$ 10.573,22 em mercadoria fora da casa.
   *
   * Quando a NF for emitida depois, ela NÃO cria título novo: amarra este
   * (ver nfe.service, emitirNfe) — senão o cliente é cobrado duas vezes.
   */
  async lancarCobranca(
    id: number,
    empresaId: number,
    usuario: string,
    dto: { vencimento?: string; formaPagamento?: string; valor?: number; parcelas?: number; cobrar?: 'boleto' | 'transferencia' },
  ) {
    const exp = await this.getExp(id, empresaId);
    if (!exp.pedidoId) throw new BadRequestException('Expedição avulsa (sem pedido) — não há a quem cobrar.');
    const pedido = await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true } });
    if (!pedido) throw new NotFoundException('Pedido da expedição não encontrado.');
    if (pedido.bonificacao) {
      throw new BadRequestException('Pedido de BONIFICAÇÃO não gera cobrança — a mercadoria é brinde/doação.');
    }
    if (exp.conferenciaStatus !== 'despachado' && exp.conferenciaStatus !== 'conferida') {
      throw new BadRequestException('Lance a cobrança depois de conferir ou despachar a expedição.');
    }
    // Já há cobrança deste pedido? Não lança de novo.
    const jaTem = await this.prisma.contaReceber.count({ where: { empresaId, pedidoId: pedido.id } });
    if (jaTem) {
      throw new ConflictException(`Este pedido já tem ${jaTem} título(s) em contas a receber — não lanço outro para não cobrar duas vezes.`);
    }

    // Valor: o do que foi REALMENTE expedido. Sem retrato e levando só parte do
    // pedido, vale o conferido — a "reserva" antiga era o pedido INTEIRO, e uma
    // expedição de 15 peças cobraria as 244. Se não dá para saber o que saiu,
    // só segue com o valor informado à mão.
    const resolvido = await garantirItensDaExpedicao(this.prisma, exp, pedido, usuario, 'pela conferência, ao lançar a cobrança');
    if (resolvido.pendencias.length && dto.valor == null) {
      throw new BadRequestException(mensagemPendencias(exp.numero, resolvido.pendencias));
    }
    // Levando o pedido inteiro, vale o total do pedido (como sempre foi).
    const doSnap = resolvido.origem === 'pedido' ? 0
      : resolvido.itens.reduce((s, i) => s + (Number(i.quantidade) || 0) * (Number(i.valorUnit) || 0), 0);
    const base = Number(dto.valor ?? (doSnap > 0 ? doSnap : Number(pedido.valorTotal)));
    if (!(base > 0)) throw new BadRequestException('Informe o valor a cobrar — não consegui calcular pelo que foi expedido.');

    // Vencimento: data informada, ou prazo em dias da forma de pagamento, ou hoje.
    // A regra mora em vencimentos.util — a venda de comodato cobra pela mesma.
    const forma = (dto.formaPagamento ?? pedido.formaPagamento ?? '').trim();
    let vencimentos: Date[]; let valores: number[];
    try {
      ({ vencimentos, valores } = planoCobranca(base, forma, dto));
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }

    // Boleto só existe onde há conta com CNAB homologado (hoje, o convênio
    // Santander da Yerevan). Nos outros CNPJs a cobrança é por transferência/PIX.
    const querBoleto = dto.cobrar === 'boleto';
    const conta = querBoleto ? await this.contaCnabDaFilial(empresaId, pedido.filialId) : null;
    if (querBoleto && !conta) {
      throw new BadRequestException(
        'Este CNPJ emissor ainda não tem conta com CNAB/convênio configurado — só a Yerevan emite boleto. Lance como transferência/PIX.',
      );
    }

    // createMany: uma única ida ao banco (o pooler do Neon derruba transação longa).
    const criados = await this.prisma.contaReceber.createMany({
      data: vencimentos.map((v, i) => ({
        empresaId, clienteId: pedido.clienteId, pedidoId: pedido.id,
        filialId: pedido.filialId ?? undefined,
        // Sem NF ainda: fica o número da expedição como documento de origem.
        documento: exp.numero, notaFiscalId: null,
        valor: new Prisma.Decimal(valores[i].toFixed(2)), vencimento: v, status: 'a_vencer' as const,
        formaCobranca: dto.cobrar ?? undefined,
      })),
    });

    await this.prisma.log.create({
      data: {
        usuario, acao: 'expedicao.cobranca.lancada',
        detalhe: `${exp.numero} (${pedido.numero}) despachada sem NF: ${criados.count} título(s), R$ ${base.toFixed(2)}`
          + (dto.cobrar ? ` · ${dto.cobrar}` : ''),
        entidade: 'Expedicao', entidadeId: String(id),
      },
    }).catch(() => undefined);

    const saida = {
      expedicao: exp.numero, pedido: pedido.numero, titulos: criados.count, valor: base,
      vencimentos: vencimentos.map((v) => v.toISOString().slice(0, 10)),
      forma: dto.cobrar ?? null,
      remessa: null as unknown, avisoBoleto: null as string | null,
    };
    if (!conta) return saida;

    // Remessa CNAB. Se o banco/convênio recusar, os títulos JÁ estão lançados —
    // o aviso volta junto e a remessa se resolve depois em Contas a Receber.
    const ids = (await this.prisma.contaReceber.findMany({
      where: { empresaId, pedidoId: pedido.id, documento: exp.numero, notaFiscalId: null },
      select: { id: true },
    })).map((t) => t.id);
    try {
      saida.remessa = await this.bancos.gerarRemessa(empresaId, usuario, conta.id, ids);
    } catch (e) {
      saida.avisoBoleto = e instanceof Error ? e.message : String(e);
    }
    return saida;
  }

  /** Conta bancária com CNAB pronto do CNPJ emissor — sem ela não há boleto. */
  private async contaCnabDaFilial(empresaId: number, filialId: number | null) {
    return this.prisma.contaBancaria.findFirst({
      where: { empresaId, ativa: true, integracao: 'cnab', ...(filialId ? { filialId } : {}) },
      orderBy: { principal: 'desc' },
      select: { id: true, filialId: true },
    });
  }

  /** Dados da etiqueta de expedição (preenchida do pedido) + QR e código de barras. */
  // ===== Plano de embalagem por caixa (packing list + etiqueta de conteúdo) =====
  private async expDaEmpresa(id: number, empresaId: number) {
    const exp = await this.prisma.expedicao.findUnique({ where: { id } });
    if (!exp) throw new NotFoundException(`Expedição ${id} não encontrada.`);
    const cliente = await this.prisma.cliente.findUnique({ where: { id: exp.clienteId } });
    if (!cliente || cliente.empresaId !== empresaId) throw new NotFoundException(`Expedição ${id} não encontrada.`);
    return { exp, cliente };
  }

  /** Salva o plano de caixas da expedição (substitui integralmente). */
  async salvarCaixas(id: number, empresaId: number, caixas: Array<{ conteudo?: Array<{ descricao?: string; cor?: string | null; tamanho?: string | null; qtd?: number }>; peso?: number; tipo?: string }>, permitirExcesso = false) {
    const { exp } = await this.expDaEmpresa(id, empresaId);
    // Caixas montadas por BIPAGEM guardam os códigos das peças que entraram nelas.
    // "Montar caixas" reescrevia o array inteiro a partir do formulário e jogava
    // esses códigos fora, junto com a marca `viaBip` — e, como as quantidades
    // passavam a vir digitadas à mão, a soma das caixas deixava de bater com o que
    // foi conferido. Foi assim que a EXP-0137 ficou com 200 peças conferidas e só
    // 198 nas caixas (60 peças "M" bipadas apareciam como 58).
    const antigas = (exp.caixas as Array<{ numero: number; pecas?: number; codigos?: string[]; viaBip?: boolean }> | null) ?? [];
    const porNumero = new Map(antigas.map((c) => [c.numero, c]));
    const limpas = (caixas ?? []).map((c, i) => {
      const numero = i + 1;
      const velha = porNumero.get(numero);
      const codigos = velha?.codigos ?? [];
      const conteudo = (c.conteudo ?? [])
        .map((l) => ({ descricao: (l.descricao ?? '').trim(), cor: l.cor?.trim() || null, tamanho: l.tamanho?.trim() || null, qtd: Math.round(Number(l.qtd) || 0) }))
        .filter((l) => l.descricao && l.qtd > 0);
      const pecas = conteudo.reduce((s, l) => s + l.qtd, 0);
      const tipo = normTipoVolume(c.tipo);
      // Mínimo que o volume pode declarar = o que a bipagem contou nele. Em pedido
      // de CONJUNTO, 2 etiquetas (polo + calça) contam 1 — o volume tem 58
      // etiquetas e 29 conjuntos (EXP-0253, 29/12/2026). Fora do conjunto, as duas
      // contagens são iguais e vale a de etiquetas, como antes.
      const contadas = velha?.viaBip && Number(velha.pecas) >= 0 ? Number(velha.pecas) : codigos.length;
      const minimo = Math.min(codigos.length, contadas);
      return { numero, conteudo, pecas, peso: c.peso != null ? Number(c.peso) : null, tipo, codigos, viaBip: !!velha?.viaBip, minimo };
    }).filter((c) => c.conteudo.length || c.codigos.length);

    // Uma caixa com peças BIPADAS não pode ser reduzida na mão: as peças estão lá
    // dentro e já saíram do estoque. Digitar menos do que foi bipado é a origem do
    // sumiço — e some em silêncio, porque ninguém soma as caixas de cabeça.
    const encolhida = limpas.find((c) => c.codigos.length > 0 && c.pecas < c.minimo);
    if (encolhida) {
      throw new BadRequestException(
        `Volume ${encolhida.numero} tem ${encolhida.minimo} peça(s) bipada(s), mas foi informado ${encolhida.pecas}. `
        + 'Para tirar peça de um volume bipado use "Devolver peça" ou "Zerar caixa" — digitar a menos faz a peça sumir da conferência.',
      );
    }
    // LIMITE por volume master (fardo 100 / caixa 50): por padrão avisa e bloqueia;
    // com `permitirExcesso` (exceção confirmada pelo operador) libera acima do padrão.
    const estourou = limpas.find((c) => c.pecas > limiteDoVolume(c.tipo));
    if (estourou && !permitirExcesso) {
      throw new BadRequestException(`Volume ${estourou.numero} (${estourou.tipo}) tem ${estourou.pecas} peças — o limite é ${limiteDoVolume(estourou.tipo)} (${estourou.tipo === 'fardo' ? 'fardo' : 'caixa'}). Divida em mais volumes ou confirme a exceção.`);
    }
    const gravar = limpas.map(({ minimo: _m, ...c }) => c);
    await this.prisma.expedicao.update({ where: { id }, data: { caixas: gravar as unknown as Prisma.InputJsonValue } });
    const totalPecas = limpas.reduce((s, c) => s + c.pecas, 0);
    // A soma dos volumes TEM de bater com o que foi conferido. Quando não bate, o
    // aviso volta na resposta em vez de a diferença ficar escondida nos volumes.
    const divergencia = exp.pecasConferidas - totalPecas;
    return {
      caixas: gravar, totalCaixas: gravar.length, totalPecas,
      conferidas: exp.pecasConferidas,
      divergencia,
      avisoDivergencia: divergencia !== 0 && exp.pecasConferidas > 0
        ? `Atenção: ${exp.pecasConferidas} peça(s) conferida(s) e ${totalPecas} nos volumes (${divergencia > 0 ? `faltam ${divergencia} nos volumes` : `${-divergencia} a mais nos volumes`}).`
        : null,
    };
  }

  /** Dados das etiquetas de conteúdo (uma por caixa) para impressão. */
  async etiquetasCaixas(id: number, empresaId: number) {
    const { exp, cliente } = await this.expDaEmpresa(id, empresaId);
    const caixas = (exp.caixas as Array<{ numero: number; conteudo: CaixaLinha[]; pecas: number; peso?: number | null }> | null) ?? [];
    if (!caixas.length) throw new BadRequestException('Nenhuma caixa montada nesta expedição. Use "Montar caixas" primeiro.');
    const pedido = exp.pedidoId ? await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, select: { numero: true } }) : null;
    const total = caixas.length;
    const etiquetas = [];
    for (const c of caixas) {
      const codigo = `${String(exp.numero).replace(/[^A-Za-z0-9]/g, '').toUpperCase()}-CX${c.numero}`;
      const [qr, barcode] = await Promise.all([
        bwipjs.toBuffer({ bcid: 'qrcode', text: codigo, scale: 4, padding: 0 }),
        bwipjs.toBuffer({ bcid: 'code128', text: codigo, scale: 2, height: 12, includetext: false, padding: 0 }),
      ]);
      etiquetas.push({
        codigo, caixaNum: c.numero, totalCaixas: total,
        expedicao: exp.numero, pedido: pedido?.numero ?? null, nf: exp.nf ?? null,
        cliente: cliente.nome, cidadeUf: cliente.cidadeUf ?? (cliente.municipio && cliente.uf ? `${cliente.municipio}/${cliente.uf}` : '—'),
        conteudo: c.conteudo, pecas: c.pecas, peso: c.peso ?? null,
        qr: 'data:image/png;base64,' + qr.toString('base64'),
        barcode: 'data:image/png;base64,' + barcode.toString('base64'),
      });
    }
    return { total, etiquetas };
  }

  async etiqueta(id: number, empresaId: number) {
    const exp = await this.prisma.expedicao.findUnique({ where: { id } });
    if (!exp) throw new NotFoundException(`Expedição ${id} não encontrada.`);
    const cliente = await this.prisma.cliente.findUnique({ where: { id: exp.clienteId } });
    if (!cliente || cliente.empresaId !== empresaId) throw new NotFoundException(`Expedição ${id} não encontrada.`);
    // Venda de mercadoria: a etiqueta de expedição só é liberada com a NF-e emitida (autorizada).
    const nfEmitida = await this.prisma.notaFiscal.findFirst({
      where: { expedicaoId: id, status: { in: ['autorizada', 'simulada'] } },
      orderBy: { id: 'desc' },
      select: { numero: true, status: true },
    });
    /**
     * Sem NF-e a etiqueta SAI, marcada como "SEM NF-e".
     *
     * O bloqueio antigo impedia qualquer etiqueta sem nota — e isso tornava o
     * "despachar sem NF" impossível na prática, porque a etiqueta MASTER é
     * justamente o que se bipa para despachar. Quem envia sem nota precisa da
     * etiqueta para fechar a caixa e concluir a entrega.
     *
     * Continua bloqueado quando existe uma NF-e EM ANDAMENTO (pendente ou
     * rejeitada): aí o caminho certo é resolver a nota, não contorná-la.
     */
    let semNf = false;
    if (!nfEmitida) {
      const pend = await this.prisma.notaFiscal.findFirst({ where: { expedicaoId: id }, orderBy: { id: 'desc' }, select: { status: true } });
      if (pend?.status === 'pendente') {
        throw new BadRequestException('Etiqueta bloqueada: a NF-e ainda está pendente de autorização na SEFAZ. Aguarde ou consulte a autorização.');
      }
      if (pend?.status === 'rejeitada') {
        throw new BadRequestException('Etiqueta bloqueada: a NF-e foi rejeitada — corrija e reemita antes de gerar a etiqueta.');
      }
      semNf = true; // nenhuma nota, ou a que havia foi cancelada
    }
    const pedido = exp.pedidoId
      ? await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true, filial: true } })
      : null;
    /**
     * O que vai no volume, na ordem de confiança:
     *  1) as CAIXAS montadas (peças bipadas — é o que está fisicamente no pacote);
     *  2) o snapshot da expedição (exp.itens, gravado na parcial/faturamento);
     *  3) só então o pedido — e aí a etiqueta sai marcada como PRÉVIA.
     *
     * Antes ia direto do snapshot para o pedido inteiro. Etiqueta impressa antes
     * de faturar uma parcial saía com o pedido todo: a EXP-0191 (PV141) foi com
     * 33 peças bipadas e NF de 33, mas a etiqueta dizia 41.
     */
    const snap = exp.itens as Array<{ produtoId: number | null; descricao: string; cor?: string | null; quantidade: number; grade?: Record<string, number> | null }> | null;
    const caixasExp = (exp.caixas as Array<{ conteudo?: CaixaLinha[] }> | null) ?? [];
    const linhasCaixa = caixasExp.flatMap((c) => c.conteudo ?? []).filter((l) => Number(l.qtd) > 0);
    const refs: Array<{ produtoId: number | null; descricao: string; cor?: string | null }> =
      [...(snap ?? []), ...((pedido?.itens ?? []) as Array<{ produtoId: number | null; descricao: string; cor?: string | null }>)];
    const norm = (s: unknown) => String(s ?? '').trim().toUpperCase();
    let previa = false;
    let baseItens: Array<{ produtoId: number | null; descricao: string; quantidade: number; grade: unknown }>;
    if (linhasCaixa.length) {
      const grupos = new Map<string, { produtoId: number | null; descricao: string; quantidade: number; grade: Record<string, number> }>();
      for (const l of linhasCaixa) {
        const k = norm(l.descricao) + '|' + norm(l.cor);
        let g = grupos.get(k);
        if (!g) {
          const ref = refs.find((r) => norm(r.descricao) === norm(l.descricao) && norm(r.cor) === norm(l.cor))
            ?? refs.find((r) => norm(r.descricao) === norm(l.descricao));
          // Com a cor: dois itens iguais em cores diferentes (polo branca × azul) não se confundem.
          g = { produtoId: ref?.produtoId ?? null, descricao: l.cor ? `${l.descricao} · ${l.cor}` : l.descricao, quantidade: 0, grade: {} };
          grupos.set(k, g);
        }
        const t = l.tamanho || 'UNICO';
        g.grade[t] = (g.grade[t] ?? 0) + Number(l.qtd);
        g.quantidade += Number(l.qtd);
      }
      baseItens = [...grupos.values()];
    } else if (snap && snap.length) {
      baseItens = snap.map((s) => ({ produtoId: s.produtoId ?? null, descricao: s.descricao, quantidade: s.quantidade, grade: s.grade ?? null }));
    } else {
      previa = true;
      baseItens = (pedido?.itens ?? []).map((i) => ({ produtoId: i.produtoId, descricao: i.descricao, quantidade: i.quantidade, grade: i.grade }));
    }
    const prodIds = baseItens.map((i) => i.produtoId).filter((x): x is number => !!x);
    const produtos = prodIds.length ? await this.prisma.produto.findMany({ where: { id: { in: prodIds } }, select: { id: true, codigo: true } }) : [];
    const codMap = new Map(produtos.map((p) => [p.id, p.codigo]));
    const itens = baseItens.map((i) => {
      const g = i.grade as Record<string, number> | null;
      const grade = g && Object.keys(g).length ? Object.entries(g).map(([t, q]) => `${t}: ${q}`).join('   ') : '—';
      return { codigo: i.produtoId ? codMap.get(i.produtoId) ?? '—' : '—', descricao: i.descricao, grade, quantidade: i.quantidade };
    });
    const totalPecas = itens.reduce((s, i) => s + i.quantidade, 0) || exp.pecas;
    const codBip = String(exp.numero).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const emp = pedido?.filial;
    const [qr, barcode] = await Promise.all([
      bwipjs.toBuffer({ bcid: 'qrcode', text: codBip, scale: 4, padding: 0 }),
      bwipjs.toBuffer({ bcid: 'code128', text: codBip, scale: 2, height: 14, includetext: false, padding: 0 }),
    ]);
    return {
      empresa: emp ? { nome: emp.nome, cnpj: emp.cnpj } : { nome: 'GRUPO CHERKESIAN', cnpj: null },
      numero: exp.numero,
      nf: exp.nf ?? null,
      // Quem imprime precisa ver na etiqueta que a carga está saindo sem nota.
      semNf,
      pedido: pedido?.numero ?? '—',
      data: new Date().toISOString(),
      codBip,
      destino: {
        nome: cliente.nome,
        endereco: cliente.logradouro ?? '—',
        cidadeUf: cliente.cidadeUf ?? (cliente.municipio && cliente.uf ? `${cliente.municipio}/${cliente.uf}` : '—'),
        cep: cliente.cep ?? '—',
        cnpj: cliente.cnpjCpf ?? '—',
      },
      lote: exp.loteId ? String(exp.loteId) : null,
      volumes: exp.volumes,
      itens,
      totalPecas,
      // Sem caixas bipadas nem snapshot: conteúdo vem do pedido e pode não ser o do pacote.
      previa,
      qr: 'data:image/png;base64,' + qr.toString('base64'),
      barcode: 'data:image/png;base64,' + barcode.toString('base64'),
    };
  }

  async findAll(empresaId: number) {
    const clienteIds = await this.clienteIdsDaEmpresa(empresaId);
    // Omite a imagem do canhoto na listagem (pesada); canhotoEm indica que há canhoto.
    const rows = await this.prisma.expedicao.findMany({
      where: { clienteId: { in: clienteIds } },
      orderBy: { id: 'desc' },
      omit: { canhotoImg: true },
    });
    // Anexa o nome do cliente e o nº do pedido de origem (identificação rápida na lista/TV).
    const clis = await this.prisma.cliente.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.clienteId))] } }, select: { id: true, nome: true } });
    const nome = new Map(clis.map((c) => [c.id, c.nome]));
    const pedIds = [...new Set(rows.map((r) => r.pedidoId).filter((x): x is number => !!x))];
    const peds = pedIds.length ? await this.prisma.pedido.findMany({ where: { id: { in: pedIds } }, select: { id: true, numero: true, bonificacao: true, formaPagamento: true, filialId: true } }) : [];
    const pedNum = new Map(peds.map((p) => [p.id, p.numero]));
    const pedInfo = new Map(peds.map((p) => [p.id, p]));
    // Despachar sem NF não gerava cobrança nenhuma. A lista marca quem saiu sem título
    // para que a cobrança possa ser lançada da própria expedição.
    const comTitulo = pedIds.length
      ? new Set((await this.prisma.contaReceber.groupBy({ by: ['pedidoId'], where: { pedidoId: { in: pedIds } } })).map((g) => g.pedidoId))
      : new Set<number | null>();
    // Boleto só nos CNPJs com CNAB/convênio homologado (hoje a Yerevan, no Santander).
    const comCnab = new Set(
      (await this.prisma.contaBancaria.findMany({ where: { empresaId, ativa: true, integracao: 'cnab' }, select: { filialId: true } }))
        .map((c) => c.filialId).filter((x): x is number => !!x),
    );
    return rows.map((r) => {
      const pi = r.pedidoId ? pedInfo.get(r.pedidoId) : null;
      const conferido = r.conferenciaStatus === 'despachado' || r.conferenciaStatus === 'conferida';
      return {
        ...r,
        clienteNome: nome.get(r.clienteId) ?? null,
        pedidoNumero: r.pedidoId ? pedNum.get(r.pedidoId) ?? null : null,
        pedidoFormaPagamento: pi?.formaPagamento ?? null,
        // Link de acompanhamento quando dá para saber a transportadora.
        rastreioUrl: ExpedicoesService.urlRastreio(r.rastreioTransp, r.transportadora),
        bonificacao: !!pi?.bonificacao,
        temCobranca: r.pedidoId ? comTitulo.has(r.pedidoId) : false,
        boletoDisponivel: !!pi?.filialId && comCnab.has(pi.filialId),
        // Saiu mercadoria, não tem NF e não tem título: falta cobrar.
        cobrancaPendente: !!r.pedidoId && conferido && !r.nf && !pi?.bonificacao && !comTitulo.has(r.pedidoId),
      };
    });
  }

  /**
   * ORDENS DE EXPEDIÇÃO abertas — tudo o que foi enviado ao setor e ainda não saiu.
   * Alimenta o Painel da Expedição (tela inicial do perfil `expedicao`).
   *
   * Sem valores: vai só o que a conferência precisa (peça, cor, tamanho, quantidade).
   * Três idas ao banco, nenhuma transação — é uma leitura que roda a cada 20 s.
   */
  async ordens(empresaId: number): Promise<OrdemExpedicao[]> {
    const clientes = await this.prisma.cliente.findMany({ where: { empresaId }, select: { id: true, nome: true } });
    const nome = new Map(clientes.map((c) => [c.id, c.nome]));
    const abertas = await this.prisma.expedicao.findMany({
      where: { clienteId: { in: [...nome.keys()] }, conferenciaStatus: { not: 'despachado' } },
      orderBy: { id: 'asc' },
      select: {
        id: true, numero: true, pedidoId: true, clienteId: true, cidadeUf: true,
        pecas: true, pecasConferidas: true, volumes: true, parcial: true, motivoAvulsa: true,
        nf: true, transportadora: true, conferenciaStatus: true, itens: true, data: true,
      },
    });
    const pedidoIds = [...new Set(abertas.map((e) => e.pedidoId).filter((x): x is number => !!x))];
    const pedidos = pedidoIds.length
      ? await this.prisma.pedido.findMany({
          where: { id: { in: pedidoIds } },
          select: {
            id: true, numero: true, prazoEntrega: true, instrucoesEntrega: true,
            itens: { select: { descricao: true, cor: true, quantidade: true, grade: true } },
          },
        })
      : [];
    const ordens = montarOrdens(abertas, nome, new Map(pedidos.map((p) => [p.id, p])));
    // Quanto falta no ESTOQUE para terminar cada ordem — sem isso, ordem travada por
    // falta de peça parecia só "parada" (EXP-0215/PV210, 90 de 300, sem aventais pretos).
    try {
      const faltas = await this.faltasNoEstoque(abertas);
      for (const o of ordens) o.faltaEstoque = faltas.get(o.id) ?? null;
    } catch (e) {
      console.warn(`[expedicoes] faltaEstoque: ${(e as Error).message}`); // o painel continua sem a conta
    }
    return ordens;
  }

  /** Bipado + estoque dos produtos das ordens abertas, em duas leituras agrupadas. */
  private async faltasNoEstoque(abertas: Array<{ id: number; pedidoId: number | null; data: Date; itens: unknown; conferenciaStatus: string }>) {
    const pend = abertas.filter((e) => e.conferenciaStatus !== 'conferida');
    const itensDe = (e: { itens: unknown }) => (Array.isArray(e.itens) ? (e.itens as Array<Record<string, unknown>>) : []);
    const pids = [...new Set(pend.flatMap((e) => itensDe(e).map((i) => Number(i.produtoId)).filter((x) => x > 0)))];
    if (!pids.length) return new Map<number, FaltaEstoque>();
    // Equivalentes: a etiqueta pode ser de um código e o pedido de outro.
    const prods = await this.prisma.produto.findMany({
      where: { OR: [{ id: { in: pids } }, { equivalenteId: { in: pids } }] },
      select: { id: true, equivalenteId: true },
    });
    const principal = new Map(prods.map((p) => [p.id, p.equivalenteId ?? p.id]));
    const canon = (pid: number | null | undefined) => (pid == null || !(pid > 0) ? null : (principal.get(pid) ?? pid));
    const todos = prods.map((p) => p.id);
    const grupos = await this.prisma.unidadeEstoque.groupBy({
      by: ['produtoId', 'cor', 'tamanho', 'status', 'pedidoId', 'expedicaoId'],
      where: {
        produtoId: { in: todos },
        OR: [
          { status: { in: ['em_estoque', 'aguardando_endereco', 'reservado'] }, expedicaoId: null },
          { status: 'despachado', expedicaoId: { in: pend.map((e) => e.id) } },
        ],
      },
      _count: { _all: true },
    });
    return calcularFaltas(
      pend.map((e) => ({ id: e.id, pedidoId: e.pedidoId, enviadaEm: e.data, itens: itensDe(e) as never })),
      grupos.map((g) => ({ produtoId: canon(g.produtoId) as number, cor: g.cor, tamanho: g.tamanho, status: g.status, pedidoId: g.pedidoId, expedicaoId: g.expedicaoId, n: g._count._all })),
      canon,
    );
  }

  // ===================== ENTREGAS DO MOTORISTA =====================
  /**
   * O que saiu com o motorista da casa (canal "MOTORISTA DA EMPRESA"): primeiro o
   * que ainda não tem canhoto, depois as últimas entregas concluídas. Sem valores
   * e sem itens. Três leituras, nenhuma transação.
   */
  async entregasDoMotorista(empresaId: number): Promise<EntregaMotorista[]> {
    const clientes = await this.prisma.cliente.findMany({ where: { empresaId }, select: { id: true, nome: true } });
    const nome = new Map(clientes.map((c) => [c.id, c.nome]));
    const saidas = await this.prisma.expedicao.findMany({
      where: {
        clienteId: { in: [...nome.keys()] },
        conferenciaStatus: 'despachado',
        transportadora: { equals: CANAL_MOTORISTA, mode: 'insensitive' },
      },
      orderBy: { id: 'desc' },
      select: {
        id: true, numero: true, pedidoId: true, clienteId: true, endereco: true, cidadeUf: true, cep: true,
        nf: true, volumes: true, pecas: true, transportadora: true, conferenciaStatus: true,
        dataSaida: true, canhotoEm: true,
      },
    });
    const pedidoIds = [...new Set(saidas.map((e) => e.pedidoId).filter((x): x is number => !!x))];
    const pedidos = pedidoIds.length
      ? await this.prisma.pedido.findMany({ where: { id: { in: pedidoIds } }, select: { id: true, numero: true, instrucoesEntrega: true } })
      : [];
    return montarEntregas(saidas, nome, new Map(pedidos.map((p) => [p.id, p])));
  }

  /** A expedição é uma entrega do motorista? Senão responde 404 — ele não sabe que as outras existem. */
  private async entregaDoMotorista(id: number, empresaId: number): Promise<Expedicao> {
    const exp = await this.garantirExp(id, empresaId);
    if (exp.conferenciaStatus !== 'despachado' || !ehEntregaDoMotorista(exp.transportadora)) {
      throw new NotFoundException('Entrega não encontrada.');
    }
    return exp;
  }

  /**
   * Canhoto enviado pelo MOTORISTA. Mesma gravação da expedição (`salvarCanhoto`),
   * com duas travas: só entrega dele, e trocar a foto só nas primeiras
   * 24 horas (`HORAS_PARA_TROCAR_FOTO`) — depois o canhoto é documento arquivado.
   */
  async canhotoDoMotorista(id: number, empresaId: number, img: string) {
    const exp = await this.entregaDoMotorista(id, empresaId);
    if (!podeTrocarFoto(exp.canhotoEm, new Date())) {
      throw new ConflictException(`Esta entrega já tem canhoto há mais de ${HORAS_PARA_TROCAR_FOTO} horas. Para trocar, fale com a expedição.`);
    }
    return this.salvarCanhoto(id, empresaId, img);
  }

  async verCanhotoDoMotorista(id: number, empresaId: number) {
    await this.entregaDoMotorista(id, empresaId);
    return this.getCanhoto(id, empresaId);
  }

  private async garantirExp(id: number, empresaId: number): Promise<Expedicao> {
    const exp = await this.prisma.expedicao.findUnique({ where: { id } });
    if (!exp) throw new NotFoundException(`Expedição ${id} não encontrada.`);
    const cli = await this.prisma.cliente.findUnique({ where: { id: exp.clienteId }, select: { empresaId: true } });
    if (!cli || cli.empresaId !== empresaId) throw new NotFoundException(`Expedição ${id} não encontrada.`);
    return exp;
  }

  /**
   * Arquiva o canhoto assinado da NF (base64): FOTO ou PDF.
   *
   * A foto é o caso do motorista, que fotografa o canhoto na entrega. O PDF é o
   * caso da transportadora, que devolve o comprovante digitalizado por e-mail —
   * e esse não dá para "tirar de novo menor", porque chega pronto de fora.
   *
   * O canhoto é prova de entrega, então um PDF tem de ser PDF de verdade: um
   * arquivo com o rótulo trocado seria arquivado como comprovante e só se
   * descobriria no dia em que o cliente contestasse a entrega.
   */
  async salvarCanhoto(id: number, empresaId: number, img: string) {
    await this.garantirExp(id, empresaId);
    const s = (img ?? '').trim();
    const ehPdf = s.startsWith('data:application/pdf;base64,');
    const ehImagem = /^data:image\/[a-zA-Z+]+;base64,/.test(s);
    if (!ehPdf && !ehImagem) {
      throw new BadRequestException('Envie uma foto ou um PDF do canhoto assinado.');
    }
    if (ehPdf) {
      if (s.length > 12_000_000) throw new BadRequestException('PDF muito grande (máx ~9 MB). Peça à transportadora um arquivo menor ou envie só a página do canhoto.');
      const partes = ArquivosService.partesDoDataUri(s);
      if (!partes || partes.bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
        throw new BadRequestException('O arquivo não é um PDF válido.');
      }
    } else if (s.length > 8_000_000) {
      throw new BadRequestException('Imagem muito grande. Tire a foto com resolução menor (máx ~6 MB).');
    }
    // Com bucket configurado a foto vai para lá e a coluna guarda só a
    // referência; sem bucket, `guardar` devolve o próprio data URI.
    const guardado = await this.arquivos.guardar(s, 'canhotos');
    const anterior = (await this.garantirExp(id, empresaId)).canhotoImg;
    await this.prisma.expedicao.update({ where: { id }, data: { canhotoImg: guardado, canhotoEm: new Date() } });
    // Trocou o canhoto: o antigo no bucket não serve mais a ninguém.
    if (anterior && anterior !== guardado) await this.arquivos.remover(anterior);
    return { ok: true, canhotoEm: new Date() };
  }

  /** Retorna a foto do canhoto arquivado.
   *  Devolve sempre data URI: a tela escreve a imagem numa janela nova, onde um
   *  caminho relativo não resolveria de forma confiável. */
  async getCanhoto(id: number, empresaId: number) {
    const exp = await this.garantirExp(id, empresaId);
    if (!exp.canhotoImg) throw new NotFoundException('Nenhum canhoto arquivado para esta expedição.');
    const img = await this.arquivos.dataUri(exp.canhotoImg);
    // A expedição diz que tem canhoto, mas o arquivo não voltou do armazenamento.
    // Antes isso virava uma imagem quebrada na tela; dizer que sumiu é melhor do
    // que deixar alguém achar que a prova de entrega está guardada.
    if (!img) throw new NotFoundException('O canhoto desta expedição está registrado, mas o arquivo não foi encontrado no armazenamento.');
    // `tipo` poupa a tela de adivinhar pelo prefixo: PDF abre em visualizador,
    // foto abre como imagem.
    const tipo = img.startsWith('data:application/pdf') ? 'pdf' : 'imagem';
    return { img, tipo, canhotoEm: exp.canhotoEm };
  }

  async create(dto: CreateExpedicaoDto, empresaId: number): Promise<Expedicao> {
    const cliente = await this.prisma.cliente.findUnique({ where: { id: dto.clienteId } });
    if (!cliente || cliente.empresaId !== empresaId) {
      throw new NotFoundException(`Cliente ${dto.clienteId} não encontrado.`);
    }
    if (dto.pedidoId) {
      const pedido = await this.prisma.pedido.findUnique({ where: { id: dto.pedidoId } });
      if (!pedido || pedido.empresaId !== empresaId) {
        throw new NotFoundException(`Pedido ${dto.pedidoId} não encontrado.`);
      }
    }

    // Se houver lote, consome (baixa lote + estoque) atomicamente com a expedição.
    if (dto.loteId) {
      const lote = await this.prisma.lote.findUnique({
        where: { id: dto.loteId },
        include: { estoque: { include: { produto: { select: { empresaId: true } } } } },
      });
      if (!lote || lote.estoque.produto.empresaId !== empresaId) {
        throw new NotFoundException(`Lote ${dto.loteId} não encontrado.`);
      }
      if (lote.quantidade < dto.pecas) {
        throw new BadRequestException(
          `Lote ${lote.codigoLote} tem apenas ${lote.quantidade} peças (pedido: ${dto.pecas}).`,
        );
      }

      return this.prisma.$transaction(async (tx) => {
        await tx.lote.update({
          where: { id: lote.id },
          data: { quantidade: { decrement: dto.pecas } },
        });
        await tx.estoque.update({
          where: { id: lote.estoqueId },
          data: { saidas: { increment: dto.pecas } },
        });
        return tx.expedicao.create({ data: await this.montarDados(dto, tx) });
      }, { maxWait: 15_000, timeout: 30_000 });
    }

    return this.prisma.expedicao.create({ data: await this.montarDados(dto, this.prisma) });
  }

  /**
   * Gera a expedição DIRETO do pedido (revenda/faturamento sem produção): pula
   * a OP, cria a expedição com as peças do pedido e avança a etapa p/ expedição.
   * Depois é só emitir a NF a partir dessa expedição.
   */
  private async pedidoParaExpedir(pedidoId: number, empresaId: number) {
    const pedido = await this.prisma.pedido.findUnique({ where: { id: pedidoId }, include: { itens: true, cliente: true } });
    if (!pedido || pedido.empresaId !== empresaId) throw new NotFoundException(`Pedido ${pedidoId} não encontrado.`);
    if (pedido.etapa === 'orcamento') throw new BadRequestException('Aprove o pedido antes de gerar a expedição.');
    // Pedido cancelado não expede: a EXP-0194 nasceu no PV04 (cancelado, duplicata
    // do PV21) e reservou estoque, somou quantidade expedida e tirou o pedido de
    // "Cancelado" sem ninguém pedir.
    if (pedido.etapa === 'cancelado') throw new ConflictException(`O pedido ${pedido.numero} está cancelado — não é possível gerar expedição.`);
    return pedido;
  }

  /**
   * A expedição do pedido: UMA aberta por pedido, com TUDO o que falta expedir
   * (ver expedicao-unica.ts). Se já existe uma aberta, o saldo entra nela; senão
   * nasce uma. O parcial se faz bipando — a NF sai só do bipado.
   */
  async criarDoPedido(pedidoId: number, empresaId: number, liberacao?: LiberacaoSemOp): Promise<Expedicao> {
    await this.pedidoParaExpedir(pedidoId, empresaId);
    // Quem chama pela tela passa `liberacao` → vale a trava de "sem OP". A rota
    // da OP (criarDaOp) não passa: ali a peça acabou de sair da produção.
    if (liberacao) await this.exigirOpOuSenha(pedidoId, empresaId, liberacao);
    const r = await garantirExpedicaoDoPedido(this.prisma, pedidoId);
    if (!r.exp) throw new ConflictException('Pedido já foi totalmente expedido.');
    return r.exp;
  }

  /**
   * "Expedição parcial" não abre mais uma expedição só com o escolhido: o pedido
   * ganha (ou atualiza) a expedição ÚNICA com o pedido completo, e o parcial é o
   * que for bipado. Mantida a rota para telas antigas; a seleção só é validada.
   */
  async criarParcial(pedidoId: number, dto: { itens: Array<{ pedidoItemId: number; quantidade?: number; grade?: Record<string, number> }> }, empresaId: number, liberacao?: LiberacaoSemOp): Promise<Expedicao> {
    const pedido = await this.pedidoParaExpedir(pedidoId, empresaId);
    const ids = new Set(pedido.itens.map((i) => i.id));
    for (const s of dto?.itens ?? []) {
      if (!ids.has(s.pedidoItemId)) throw new BadRequestException(`Item ${s.pedidoItemId} não pertence ao pedido ${pedido.numero}.`);
    }
    return this.criarDoPedido(pedidoId, empresaId, liberacao);
  }

  /**
   * Itens de PRODUÇÃO com saldo a expedir que não têm OP nem peça pronta.
   *
   * Nasceu do PV205 (Santa Rita, 18/12/2026): o "Gerar OP" recusou por falta de
   * piloto, e 18 s depois o pedido foi expedido direto — 63 jalecos saíram sem
   * OP, sem baixa de tecido e sem custo de produção. Revenda continua livre.
   * Cobre o item: OP do pedido (ou do pai/irmãos, no desmembrado) para o
   * produto, ou peça em estoque livre / reservada para o pedido.
   */
  async pendenciasSemOp(pedidoId: number): Promise<PendenciaSemOp[]> {
    const pedido = await this.prisma.pedido.findUnique({ where: { id: pedidoId }, include: { itens: true } });
    if (!pedido) return [];
    const saldo = pedido.itens
      .map((i) => ({ i, falta: Math.max(0, i.quantidade - (i.quantidadeExpedida ?? 0)) }))
      .filter((x) => x.falta > 0);
    if (!saldo.length) return [];
    const prodIds = [...new Set(saldo.map((x) => x.i.produtoId).filter((x): x is number => x != null))];
    const prods = prodIds.length
      ? await this.prisma.produto.findMany({ where: { id: { in: prodIds } }, select: { id: true, codigo: true, tipo: true, componentes: true } })
      : [];
    const prodDe = new Map(prods.map((p) => [p.id, p]));
    // Desmembrado (PV205-1) herda as OPs do pai e dos irmãos.
    const raiz = pedido.pedidoPaiId ?? pedido.id;
    const familia = await this.prisma.pedido.findMany({ where: { OR: [{ id: raiz }, { pedidoPaiId: raiz }] }, select: { id: true } });
    const famIds = [...new Set([pedido.id, ...familia.map((f) => f.id)])];
    const ops = await this.prisma.oP.findMany({ where: { pedidoId: { in: famIds }, status: { not: 'cancelado' } }, select: { produtoId: true } });
    const comOp = new Set(ops.map((o) => o.produtoId ?? -1));

    const pend: PendenciaSemOp[] = [];
    for (const { i, falta } of saldo) {
      const p = i.produtoId != null ? prodDe.get(i.produtoId) : undefined;
      if (p?.tipo === 'revenda') continue;
      const comps = ((p?.componentes as Array<{ produtoId: number }> | null) ?? []).filter((c) => c && c.produtoId);
      const alvos = comps.length ? comps.map((c) => c.produtoId) : [i.produtoId ?? -1];
      if (alvos.some((id) => comOp.has(id))) continue;
      if (i.produtoId != null && !comps.length) {
        const pecas = await this.prisma.unidadeEstoque.count({
          where: {
            empresaId: pedido.empresaId,
            produtoId: i.produtoId,
            OR: [
              { status: 'em_estoque', pedidoId: null },
              { status: { in: ['em_estoque', 'reservado'] }, pedidoId: { in: famIds } },
            ],
          },
        });
        if (pecas >= falta) continue;
      }
      pend.push({ pedidoItemId: i.id, codigo: p?.codigo ?? null, descricao: i.descricao, falta });
    }
    return pend;
  }

  /** Tentativas erradas por usuário: a senha é curta, então errou 5 vezes, espera 15 min. */
  private readonly errosSenha = new Map<string, { n: number; ate: number }>();

  private async exigirOpOuSenha(pedidoId: number, empresaId: number, lib: LiberacaoSemOp): Promise<void> {
    const pend = await this.pendenciasSemOp(pedidoId);
    if (!pend.length) return;
    const lista = pend.map((p) => `${p.codigo ?? p.descricao} (${p.falta} pç)`).join(', ');
    if (!lib.senha) {
      throw new ConflictException({
        statusCode: 409,
        codigo: 'EXPEDICAO_SEM_OP',
        itens: pend,
        message: `Sem OP para: ${lista}. Item de produção só vai para a expedição com OP — ou com a senha de liberação.`,
      });
    }
    const chave = `${empresaId}:${lib.usuario}`;
    const bloq = this.errosSenha.get(chave);
    if (bloq && bloq.n >= 5 && bloq.ate > Date.now()) {
      throw new ForbiddenException('Muitas tentativas erradas. Aguarde 15 minutos ou peça ao administrador.');
    }
    const emp = await this.prisma.empresa.findUnique({ where: { id: empresaId }, select: { senhaLiberaExpedicao: true } });
    if (!emp?.senhaLiberaExpedicao) {
      throw new ForbiddenException('A senha de liberação ainda não foi cadastrada. O administrador cadastra em Expedição › 🔒 Senha de liberação.');
    }
    if (!(await bcrypt.compare(String(lib.senha), emp.senhaLiberaExpedicao))) {
      const n = (bloq && bloq.ate > Date.now() ? bloq.n : 0) + 1;
      this.errosSenha.set(chave, { n, ate: Date.now() + 15 * 60_000 });
      await this.prisma.log.create({ data: { usuario: lib.usuario, acao: 'Senha de liberação ERRADA (expedição sem OP)', entidade: 'pedido', entidadeId: String(pedidoId), detalhe: `Tentativa ${n} — itens: ${lista}.`, ip: lib.ip } });
      throw new ForbiddenException('Senha de liberação incorreta.');
    }
    this.errosSenha.delete(chave);
    await this.prisma.log.create({ data: { usuario: lib.usuario, acao: 'Expedição liberada SEM OP (senha)', entidade: 'pedido', entidadeId: String(pedidoId), detalhe: `Expediu sem OP: ${lista}.`, ip: lib.ip } });
  }

  /** Senha de liberação já cadastrada? (nunca devolve a senha) */
  async senhaLiberacaoStatus(empresaId: number) {
    const emp = await this.prisma.empresa.findUnique({ where: { id: empresaId }, select: { senhaLiberaExpedicao: true } });
    return { cadastrada: !!emp?.senhaLiberaExpedicao };
  }

  /** ADMIN: cadastra/troca a senha de liberação. Guarda só o hash. */
  async definirSenhaLiberacao(empresaId: number, senha: string, usuario: string) {
    const s = String(senha ?? '').trim();
    if (s.length < 4 || s.length > 32) throw new BadRequestException('A senha de liberação precisa ter de 4 a 32 caracteres.');
    await this.prisma.empresa.update({ where: { id: empresaId }, data: { senhaLiberaExpedicao: await bcrypt.hash(s, 10) } });
    this.errosSenha.clear();
    await this.prisma.log.create({ data: { usuario, acao: 'Senha de liberação da expedição sem OP cadastrada/trocada', entidade: 'empresa', entidadeId: String(empresaId) } });
    return { ok: true };
  }

  /**
   * Expedição das peças que a produção acabou de etiquetar com destino EXPEDIÇÃO.
   *
   * A ordem aparece na hora no Painel da Expedição (antes a peça "ia para a
   * expedição" e não aparecia). Desde 21/12/2026 ela é a expedição ÚNICA do
   * pedido, com o pedido completo: cada OP abrindo a sua gerou cinco expedições
   * de uma peça no PV237 e as etiquetas master se misturaram nos pacotes.
   */
  async criarDaOp(opId: number, gradeRaw: Record<string, unknown>, empresaId: number): Promise<Expedicao> {
    const op = await this.prisma.oP.findUnique({ where: { id: opId }, select: { numero: true, pedidoId: true } });
    if (!op) throw new NotFoundException(`OP ${opId} não encontrada.`);
    if (!op.pedidoId) throw new BadRequestException(`A ${op.numero} não é de pedido: as peças ficam no estoque.`);
    const total = Object.values(gradeRaw ?? {}).reduce((s: number, q) => s + Math.max(0, Math.floor(Number(q) || 0)), 0);
    if (!total) throw new BadRequestException('Informe as peças que vão para a expedição.');
    // As peças entram na expedição ÚNICA do pedido (pedido completo); quem
    // expede bipa o que está pronto. Antes cada OP abria uma expedição própria.
    return this.criarDoPedido(op.pedidoId, empresaId);
  }

  /**
   * Itens da expedição em formato EDITÁVEL (admin): quantidade DESTA remessa por
   * tamanho + o máximo que pode virar (limite do pedido descontando o que já foi
   * expedido em OUTRAS remessas).
   */
  async itensEditaveis(id: number, empresaId: number) {
    const exp = await this.getExp(id, empresaId);
    const snap = (exp.itens as Array<{ pedidoItemId?: number; descricao?: string; cor?: string | null; grade?: Record<string, number> | null; quantidade?: number }> | null) ?? [];
    const pedido = exp.pedidoId ? await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true } }) : null;
    const pedById = new Map((pedido?.itens ?? []).map((i) => [i.id, i]));
    const itens = snap.map((it) => {
      const ped = it.pedidoItemId != null ? pedById.get(it.pedidoItemId) : undefined;
      const grade = it.grade && typeof it.grade === 'object' ? it.grade : null;
      if (grade) {
        const orderGrade = (ped?.grade as Record<string, number> | null) ?? {};
        const jaExp = (ped?.gradeExpedida as Record<string, number> | null) ?? {};
        const sizes = [...new Set([...Object.keys(orderGrade), ...Object.keys(grade)])];
        const linhas = sizes.map((t) => {
          const atual = Number(grade[t] ?? 0);
          const outras = Math.max(0, Number(jaExp[t] ?? 0) - atual);
          const max = Math.max(atual, Number(orderGrade[t] ?? 0) - outras);
          return { tamanho: t, atual, max };
        });
        return { pedidoItemId: it.pedidoItemId, descricao: it.descricao, cor: it.cor ?? null, temGrade: true, linhas, quantidade: null as number | null, max: null as number | null };
      }
      const atual = Number(it.quantidade ?? 0);
      const outras = Math.max(0, Number(ped?.quantidadeExpedida ?? 0) - atual);
      const max = Math.max(atual, Number(ped?.quantidade ?? atual) - outras);
      return { pedidoItemId: it.pedidoItemId, descricao: it.descricao, cor: it.cor ?? null, temGrade: false, linhas: [], quantidade: atual, max };
    });
    return { numero: exp.numero, pecas: exp.pecas, conferidas: exp.pecasConferidas, itens };
  }

  /**
   * ADMIN: edita as quantidades DESTA expedição (incluir a mais / tirar), mexendo
   * no esperado da conferência e sincronizando o expedido do pedido.
   */
  async editarItens(
    id: number, empresaId: number,
    itensDto: Array<{ pedidoItemId: number; grade?: Record<string, number>; quantidade?: number }>,
  ) {
    const exp = await this.getExp(id, empresaId);
    if (exp.conferenciaStatus === 'despachado') throw new ConflictException('Expedição já despachada — não é possível editar as quantidades.');
    const pedido = exp.pedidoId ? await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true } }) : null;
    const snap = (exp.itens as Array<{ pedidoItemId?: number; produtoId?: number | null; descricao?: string; cor?: string | null; valorUnit?: number; grade?: Record<string, number> | null; quantidade?: number }> | null) ?? [];
    const dtoById = new Map((itensDto ?? []).map((i) => [i.pedidoItemId, i]));

    return this.prisma.$transaction(async (tx) => {
      let novasPecas = 0;
      const novoSnap: typeof snap = [];
      const pedUpd: Array<{ id: number; data: Prisma.PedidoItemUpdateInput }> = [];
      for (const it of snap) {
        const dto = it.pedidoItemId != null ? dtoById.get(it.pedidoItemId) : undefined;
        const ped = it.pedidoItemId != null ? (pedido?.itens ?? []).find((p) => p.id === it.pedidoItemId) : undefined;
        const oldGrade = it.grade && typeof it.grade === 'object' ? it.grade : null;
        const oldQtd = Number(it.quantidade ?? 0);
        if (!dto) { novoSnap.push(it); novasPecas += oldQtd; continue; }

        if (oldGrade) {
          const orderGrade = (ped?.grade as Record<string, number> | null) ?? {};
          const jaExp = (ped?.gradeExpedida as Record<string, number> | null) ?? {};
          const gradeExpUpd: Record<string, number> = { ...jaExp };
          const newGrade: Record<string, number> = {};
          let itemQtd = 0;
          const sizes = [...new Set([...Object.keys(oldGrade), ...Object.keys(dto.grade ?? {})])];
          for (const t of sizes) {
            const nv = Math.max(0, Math.floor(Number((dto.grade ?? {})[t] ?? oldGrade[t] ?? 0)));
            const ov = Number(oldGrade[t] ?? 0);
            if (ped && nv !== ov) {
              const outras = Number(jaExp[t] ?? 0) - ov;
              const novoExp = outras + nv;
              const ordered = Number(orderGrade[t] ?? 0);
              if (novoExp < 0 || novoExp > ordered) {
                throw new BadRequestException(`"${it.descricao}" TAM ${t}: ficaria ${novoExp} expedido, fora do limite do pedido (0–${ordered}).`);
              }
              gradeExpUpd[t] = novoExp;
            }
            if (nv > 0) newGrade[t] = nv;
            itemQtd += nv;
          }
          // Item zerado (nada conferido) NÃO fica no snapshot — não pode ir p/ a NF.
          if (itemQtd > 0) novoSnap.push({ ...it, grade: Object.keys(newGrade).length ? newGrade : null, quantidade: itemQtd });
          novasPecas += itemQtd;
          if (ped) {
            const qExp = Object.values(gradeExpUpd).reduce((a, b) => a + (Number(b) || 0), 0);
            pedUpd.push({ id: ped.id, data: { gradeExpedida: gradeExpUpd as unknown as Prisma.InputJsonValue, quantidadeExpedida: qExp } });
          }
        } else {
          const nv = Math.max(0, Math.floor(Number(dto.quantidade ?? oldQtd)));
          if (ped && nv !== oldQtd) {
            const outras = Number(ped.quantidadeExpedida ?? 0) - oldQtd;
            const novoExp = outras + nv;
            if (novoExp < 0 || novoExp > ped.quantidade) {
              throw new BadRequestException(`"${it.descricao}": ficaria ${novoExp} expedido, fora do limite do pedido (0–${ped.quantidade}).`);
            }
            pedUpd.push({ id: ped.id, data: { quantidadeExpedida: novoExp } });
          }
          if (nv > 0) novoSnap.push({ ...it, quantidade: nv });
          novasPecas += nv;
        }
      }
      if (novasPecas < (exp.pecasConferidas ?? 0)) {
        throw new BadRequestException(`Você já conferiu ${exp.pecasConferidas} peça(s) — não dá para reduzir o total para ${novasPecas}. Devolva/zere peças antes.`);
      }
      for (const u of pedUpd) await tx.pedidoItem.update({ where: { id: u.id }, data: u.data });
      const completou = (exp.pecasConferidas ?? 0) >= novasPecas;
      await tx.expedicao.update({
        where: { id },
        data: {
          itens: novoSnap as unknown as Prisma.InputJsonValue,
          pecas: novasPecas,
          conferenciaStatus: exp.conferenciaStatus === 'pendente' ? 'pendente' : (completou ? 'conferida' : 'conferindo'),
          ...(completou ? {} : { conferidoEm: null }),
        },
      });
      if (pedido) {
        const atual = await tx.pedidoItem.findMany({ where: { pedidoId: pedido.id }, select: { quantidade: true, quantidadeExpedida: true } });
        const totalmente = atual.every((i) => (i.quantidadeExpedida ?? 0) >= i.quantidade);
        await tx.pedido.update({ where: { id: pedido.id }, data: totalmente ? { etapa: 'expedicao', status: 'Expedição' } : { status: 'Expedição parcial' } }).catch(() => undefined);
      }
      return { ok: true, mensagem: `Quantidades atualizadas — expedição agora com ${novasPecas} peça(s).`, pecas: novasPecas };
    }, { maxWait: 15_000, timeout: 30_000 });
  }

  /**
   * ADMIN: ajusta a expedição para levar SÓ o que já foi CONFERIDO (bipado) —
   * reduz o snapshot ao conferido, sincroniza o expedido do pedido e marca como
   * conferida. Assim a NF sai só do conferido e "expedido = NF" (o resto volta
   * para o residual do pedido). Reusa editarItens (valida limites do pedido).
   */
  async ajustarAoConferido(id: number, empresaId: number) {
    const exp = await this.getExp(id, empresaId);
    if (exp.conferenciaStatus === 'despachado') throw new ConflictException('Expedição já despachada.');
    if ((exp.pecasConferidas ?? 0) <= 0) throw new BadRequestException('Nada conferido ainda — bipe ao menos uma peça.');
    const snap = (exp.itens as Array<{ pedidoItemId?: number; descricao?: string; cor?: string | null; grade?: Record<string, number> | null; quantidade?: number }> | null) ?? [];

    const norm = (s: unknown) => String(s ?? '').trim().toUpperCase();
    const corKey = (s: unknown) => {
      const c = norm(s); const code = (c.match(/^\d+/) || [])[0];
      if (code) return code;
      const w = c.replace(/^\d+\s*/, '').replace(/\bLOTE.*$/, '').trim().split(' ').filter(Boolean);
      return w[0] ?? '';
    };
    // Conferido por (desc|cor|tam) e por (desc|cor) — do conteúdo das caixas.
    const caixas = (exp.caixas as Array<{ conteudo?: CaixaLinha[] }> | null) ?? [];
    const confSize = new Map<string, number>();
    const confTot = new Map<string, number>();
    for (const c of caixas) for (const l of c.conteudo ?? []) {
      const ik = norm(l.descricao) + '|' + corKey(l.cor);
      confSize.set(ik + '|' + this.normTamanho(l.tamanho), (confSize.get(ik + '|' + this.normTamanho(l.tamanho)) ?? 0) + (Number(l.qtd) || 0));
      confTot.set(ik, (confTot.get(ik) ?? 0) + (Number(l.qtd) || 0));
    }

    const itensDto = snap
      .filter((it) => it.pedidoItemId != null)
      .map((it) => {
        const ik = norm(it.descricao) + '|' + corKey(it.cor);
        const grade = it.grade && typeof it.grade === 'object' && Object.keys(it.grade).length ? it.grade : null;
        if (grade) {
          const g: Record<string, number> = {};
          for (const t of Object.keys(grade)) g[t] = confSize.get(ik + '|' + this.normTamanho(t)) ?? 0;
          return { pedidoItemId: it.pedidoItemId as number, grade: g };
        }
        return { pedidoItemId: it.pedidoItemId as number, quantidade: confTot.get(ik) ?? 0 };
      });

    return this.editarItens(id, empresaId, itensDto);
  }

  /**
   * Expedição ligada a um pedido mas SEM retrato de itens (nasceu do formulário
   * manual): devolve os itens do pedido com o que ainda falta expedir e a
   * sugestão que a conferência permite — para o admin dizer o que ela leva.
   */
  async itensADefinir(id: number, empresaId: number) {
    const exp = await this.getExp(id, empresaId);
    if (((exp.itens as unknown[] | null) ?? []).length) throw new ConflictException(`${exp.numero} já tem os itens definidos — use "Editar quantidades".`);
    if (!exp.pedidoId) throw new BadRequestException('Expedição sem pedido — não há itens de pedido para escolher.');
    const pedido = await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true } });
    if (!pedido) throw new NotFoundException('Pedido da expedição não encontrado.');
    const r = await resolverItensDaExpedicao(this.prisma, exp, pedido);
    const sug = new Map(r.itens.map((i) => [i.pedidoItemId, i]));
    return {
      numero: exp.numero, pedido: pedido.numero, pecas: exp.pecas, conferidas: exp.pecasConferidas,
      despachada: exp.conferenciaStatus === 'despachado',
      pendencias: r.pendencias,
      itens: pedido.itens.map((it) => {
        const res = residualDoItem(it);
        const s = r.origem === 'pedido' ? undefined : sug.get(it.id);
        if (res.porTamanho) {
          return {
            pedidoItemId: it.id, descricao: it.descricao, cor: it.cor ?? null, temGrade: true, valorUnit: Number(it.valorUnit),
            linhas: Object.entries(res.porTamanho).map(([t, max]) => ({ tamanho: t, max, atual: Math.min(max, Number(s?.grade?.[t] ?? 0)) })),
            quantidade: null as number | null, max: null as number | null,
          };
        }
        return { pedidoItemId: it.id, descricao: it.descricao, cor: it.cor ?? null, temGrade: false, valorUnit: Number(it.valorUnit), linhas: [], quantidade: Math.min(res.total, Number(s?.quantidade ?? 0)), max: res.total };
      }),
    };
  }

  /**
   * ADMIN: define O QUE ESTA EXPEDIÇÃO LEVA quando ela não tem retrato e a
   * conferência não basta para dizer (ex.: bipou CONJUNTO e o pedido tem camisa
   * e calça separadas; ou conferiu a mais que o pedido).
   *
   * Grava o retrato e abate o expedido do pedido — daí em diante a NF, a
   * cobrança e o residual enxergam só isso. Vale também para expedição já
   * despachada: é justamente o caso em que a mercadoria saiu e a nota ainda não.
   * A contagem física (peças/volumes conferidos) NÃO muda.
   */
  async definirItens(
    id: number, empresaId: number, usuario: string,
    itensDto: Array<{ pedidoItemId: number; grade?: Record<string, number>; quantidade?: number }>,
  ) {
    const exp = await this.getExp(id, empresaId);
    if (((exp.itens as unknown[] | null) ?? []).length) throw new ConflictException(`${exp.numero} já tem os itens definidos — use "Editar quantidades".`);
    if (!exp.pedidoId) throw new BadRequestException('Expedição sem pedido — não há itens de pedido para escolher.');
    const nfAtiva = await this.prisma.notaFiscal.findFirst({ where: { expedicaoId: id, status: { in: ['pendente', 'autorizada', 'simulada'] } } });
    if (nfAtiva) throw new ConflictException(`${exp.numero} já tem a NF ${nfAtiva.numero} — cancele a nota antes de mudar os itens.`);
    const pedido = await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true } });
    if (!pedido) throw new NotFoundException('Pedido da expedição não encontrado.');
    const porId = new Map(pedido.itens.map((i) => [i.id, i]));

    const itens: ItemExpedicao[] = [];
    for (const d of itensDto ?? []) {
      const it = porId.get(Number(d.pedidoItemId));
      if (!it) throw new BadRequestException(`Item ${d.pedidoItemId} não pertence ao pedido ${pedido.numero}.`);
      const res = residualDoItem(it);
      if (res.porTamanho) {
        const grade: Record<string, number> = {};
        for (const [t, qRaw] of Object.entries(d.grade ?? {})) {
          const q = Math.floor(Number(qRaw) || 0);
          if (q <= 0) continue;
          const max = res.porTamanho[t] ?? 0;
          if (q > max) throw new BadRequestException(`"${it.descricao}" TAM ${t}: máximo ${max} (o que falta expedir do pedido).`);
          grade[t] = q;
        }
        const qtd = Object.values(grade).reduce((a, b) => a + b, 0);
        if (qtd > 0) itens.push({ pedidoItemId: it.id, produtoId: it.produtoId, descricao: it.descricao, cor: it.cor ?? null, quantidade: qtd, valorUnit: Number(it.valorUnit), grade });
      } else {
        const q = Math.floor(Number(d.quantidade) || 0);
        if (q < 0 || q > res.total) throw new BadRequestException(`"${it.descricao}": máximo ${res.total} (o que falta expedir do pedido).`);
        if (q > 0) itens.push({ pedidoItemId: it.id, produtoId: it.produtoId, descricao: it.descricao, cor: it.cor ?? null, quantidade: q, valorUnit: Number(it.valorUnit), grade: null });
      }
    }
    if (!itens.length) throw new BadRequestException('Informe ao menos uma quantidade.');

    await this.prisma.$transaction((tx) => gravarRetrato(tx, exp, itens, pedido.itens), { maxWait: 15_000, timeout: 30_000 });
    await logRetrato(this.prisma, exp, itens, usuario, 'definido à mão pelo administrador');
    const pecas = itens.reduce((s, i) => s + i.quantidade, 0);
    const valor = itens.reduce((s, i) => s + i.quantidade * i.valorUnit, 0);
    return { ok: true, pecas, valor: Number(valor.toFixed(2)), mensagem: `${exp.numero}: a nota vai levar ${pecas} peça(s) em ${itens.length} item(ns).` };
  }

  // ===================== DUPLA CONFERÊNCIA + DESPACHO =====================
  private async getExp(id: number, empresaId: number) {
    const exp = await this.prisma.expedicao.findUnique({ where: { id } });
    if (!exp) throw new NotFoundException(`Expedição ${id} não encontrada.`);
    const cliente = await this.prisma.cliente.findUnique({ where: { id: exp.clienteId } });
    if (!cliente || cliente.empresaId !== empresaId) throw new NotFoundException(`Expedição ${id} não encontrada.`);
    return exp;
  }

  /**
   * De qual expedição ABERTA esta peça é, quando ela não pertence à que está
   * sendo conferida. Procura pelo vínculo direto da etiqueta e, na falta dele,
   * por uma expedição em conferência que espere este produto.
   *
   * Devolve só o rótulo ("EXP-0141 · PV168") ou null — é informação para a
   * mensagem de erro, não decisão: a bipagem continua recusada de qualquer jeito.
   */
  private async expedicaoDaPeca(
    tx: Prisma.TransactionClient,
    un: { produtoId: number | null; pedidoId: number | null; expedicaoId: number | null },
    expedicaoAtual: number,
  ): Promise<string | null> {
    const rotulo = async (e: { numero: string; pedidoId: number | null }) => {
      const ped = e.pedidoId ? await tx.pedido.findUnique({ where: { id: e.pedidoId }, select: { numero: true } }) : null;
      return ped ? `${e.numero} · ${ped.numero}` : e.numero;
    };
    // 1) A etiqueta já aponta para uma expedição.
    if (un.expedicaoId && un.expedicaoId !== expedicaoAtual) {
      const e = await tx.expedicao.findUnique({ where: { id: un.expedicaoId }, select: { numero: true, pedidoId: true } });
      if (e) return rotulo(e);
    }
    // 2) A etiqueta está reservada para um pedido: acha a expedição dele.
    if (un.pedidoId) {
      const e = await tx.expedicao.findFirst({
        where: { pedidoId: un.pedidoId, id: { not: expedicaoAtual }, conferenciaStatus: { not: 'despachado' } },
        select: { numero: true, pedidoId: true },
        orderBy: { id: 'desc' },
      });
      if (e) return rotulo(e);
    }
    // 3) Sem vínculo: alguma expedição em conferência espera ESTE produto?
    if (un.produtoId != null) {
      const abertas = await tx.expedicao.findMany({
        where: { id: { not: expedicaoAtual }, conferenciaStatus: { in: ['pendente', 'conferindo', 'conferida'] } },
        select: { numero: true, pedidoId: true, itens: true },
        orderBy: { id: 'desc' },
        take: 40,
      });
      for (const e of abertas) {
        const itens = (e.itens as Array<{ produtoId: number | null }> | null) ?? [];
        if (itens.some((i) => i.produtoId === un.produtoId)) return rotulo(e);
      }
    }
    return null;
  }

  /** Normaliza o tamanho p/ casar grade x etiqueta (ex.: "G1 (FRISO VERMELHO)" -> "G1"). */
  /**
   * PEÇA DE CONJUNTO (polo/calça de uma linha que vende o conjunto): quanto
   * esta bipagem — ou devolução — muda na contagem de conjuntos. Devolve null
   * quando a peça não é componente de nenhuma linha (aí vale a recusa normal).
   * Recalcula do zero a partir das etiquetas já conferidas (ver conjuntos.ts).
   */
  private async deltaConjunto(
    tx: Prisma.TransactionClient,
    empresaId: number,
    snapItens: Array<{ produtoId: number | null; descricao?: string; cor: string | null; grade?: Record<string, number> | null; quantidade?: number }>,
    un: { codigo: string; produtoId: number | null; cor: string | null; tamanho: string | null; descricao?: string | null },
    conferidos: string[],
    modo: 'bipar' | 'devolver',
  ): Promise<{ add: number; linha: (typeof snapItens)[number] | null; tamanho: string } | null> {
    if (un.produtoId == null) return null;
    const idsLinhas = snapItens.map((it) => it.produtoId).filter((x): x is number => x != null);
    if (!idsLinhas.length) return null;
    const prods = await tx.produto.findMany({ where: { id: { in: idsLinhas } }, select: { id: true, componentes: true } });
    const compsDe = new Map(prods.map((p) => [p.id, ((p.componentes as Array<{ produtoId: number }> | null) ?? []).map((c) => Number(c?.produtoId)).filter((x) => x > 0)]));
    const todosComp = [...new Set([...compsDe.values()].flat())];
    if (!todosComp.length) return null;
    // Equivalência (CAL-003 = CAL-004) também vale para o componente.
    const eq = await tx.produto.findMany({ where: { id: { in: [...todosComp, un.produtoId] } }, select: { id: true, equivalenteId: true } });
    const eqMap = new Map(eq.map((r) => [r.id, r.equivalenteId ?? r.id]));
    const canon = (pid: number) => eqMap.get(pid) ?? pid;
    const linhas: LinhaConjunto[] = [];
    snapItens.forEach((it, idx) => {
      const comps = it.produtoId != null ? compsDe.get(it.produtoId) ?? [] : [];
      if (comps.length < 2) return;
      const grade: Record<string, number> = {};
      for (const [t, q] of Object.entries(it.grade ?? {})) if (Number(q) > 0) grade[this.normTamanho(t)] = Number(q);
      if (!Object.keys(grade).length) grade['*'] = Number(it.quantidade ?? 0);
      linhas.push({ idx, cor: it.cor ?? null, grade, componentes: comps.map(canon) });
    });
    const pid = canon(un.produtoId);
    const cor = (a: string | null, b: string | null) => this.corCombina(a, b);
    const dono = linhas.find((l) => l.componentes.includes(pid) && cor(l.cor, un.cor));
    if (!dono) return null;

    const outrosCods = conferidos.filter((c) => c !== un.codigo && !/^KIT-/i.test(c) && !/-CX\d+$/i.test(c));
    const outros = outrosCods.length
      ? await tx.unidadeEstoque.findMany({ where: { codigo: { in: outrosCods }, empresaId }, select: { produtoId: true, cor: true, tamanho: true } })
      : [];
    const comps = new Set(linhas.flatMap((l) => l.componentes));
    const pecas: PecaConjunto[] = outros
      .filter((o) => o.produtoId != null && comps.has(canon(o.produtoId)))
      .map((o) => ({ produtoId: canon(o.produtoId as number), cor: o.cor ?? null, tamanho: this.normTamanho(o.tamanho) }));
    const esta: PecaConjunto = { produtoId: pid, cor: un.cor ?? null, tamanho: this.normTamanho(un.tamanho) };
    const nome = (id: number) => (id === pid ? (un.descricao ?? 'Peça') : `Peça (produto ${id})`);
    const sem = montarConjuntos(linhas, pecas, cor, nome);
    const com = montarConjuntos(linhas, [...pecas, esta], cor, nome);
    if (modo === 'bipar' && com.excesso) throw new BadRequestException(com.excesso);
    const add = Math.max(0, com.total - sem.total);
    const mudou = linhaQueMudou(sem, com);
    const linhaIdx = mudou?.idx ?? dono.idx;
    const tamanho = mudou && mudou.tamanho !== '*' ? mudou.tamanho : esta.tamanho;
    return { add, linha: snapItens[linhaIdx] ?? null, tamanho };
  }

  private normTamanho(s?: string | null): string {
    return String(s ?? '').trim().toUpperCase().split(/[\s(]/)[0];
  }

  /** Casa a cor da linha do pedido (ex.: "9158 Cinza Chumbo Mescla") com a cor da
   *  etiqueta (ex.: "9158 CINZA CHUMBO MESCLA LOTE: x" ou só "CINZA"). Código numérico
   *  tem prioridade; sem código, casa pela 1ª palavra de cor. */
  private corCombina(itemCor?: string | null, stockCor?: string | null): boolean {
    if (!itemCor) return true;
    const ic = String(itemCor).toUpperCase().replace(/\s+/g, ' ').trim();
    const sc = String(stockCor ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
    if (!sc) return false;
    const itok = (ic.match(/^\d+/) || [])[0];
    const stok = (sc.match(/^\d+/) || [])[0];
    if (stok) return itok ? itok === stok : sc.includes(ic.split(' ')[0]);
    const iw = ic.replace(/^\d+\s*/, '').replace(/\bLOTE.*$/, '').trim().split(' ').filter(Boolean);
    const sw = sc.replace(/^\d+\s*/, '').replace(/\bLOTE.*$/, '').trim().split(' ').filter(Boolean);
    return !!(iw[0] && sw[0] && iw[0] === sw[0]);
  }

  private extrairCodigo(input: string): string {
    let t = (input ?? '').trim();
    if (t.startsWith('{')) { try { t = String(JSON.parse(t).kit ?? '').trim() || t; } catch { /* mantém t */ } }
    // O leitor às vezes GRUDA a mesma etiqueta 2x ("UN-...589UN-...589") ou vem com lixo
    // em volta. Extrai o PRIMEIRO código canônico — assim a leitura dupla normaliza para o
    // mesmo código e a idempotência recusa (não conta em dobro).
    const un = t.match(/UN-\d{8}-\d{6}/i);
    if (un) return un[0].toUpperCase();
    const kit = t.match(/KIT-\d{8}-\d{6}/i);
    if (kit) return kit[0].toUpperCase();
    const cx = t.match(/[A-Za-z0-9]+-CX\d+/i);
    if (cx) return cx[0].toUpperCase();
    return t;
  }

  async conferencia(id: number, empresaId: number) {
    const exp = await this.getExp(id, empresaId);
    const caixas = ((exp.caixas as Array<{ numero: number; pecas: number; conferida?: boolean; viaBip?: boolean; conteudo?: CaixaLinha[] }> | null) ?? [])
      .map((c) => ({ numero: c.numero, pecas: c.pecas, conferida: !!c.conferida, viaBip: !!c.viaBip, conteudo: c.conteudo ?? [] }));

    // Grade da conferência: esperado × conferido × falta, por (descrição · tamanho).
    // Esperado vem do snapshot de itens da expedição (com grade); se não houver,
    // cai nos itens do pedido de origem. Conferido vem do conteúdo das caixas bipadas.
    const norm = (s: unknown) => String(s ?? '').trim().toUpperCase();
    // Chave de COR estável (mesmo critério do corCombina): usa o CÓDIGO numérico
    // se houver (ex.: "9158"), senão a 1ª palavra de cor (ex.: "CINZA"). Assim
    // Cinza (9158) e Verde (2187) NUNCA colidem, mesmo com igual descrição/tamanho.
    const corKey = (s: unknown) => {
      const c = norm(s);
      const code = (c.match(/^\d+/) || [])[0];
      if (code) return code;
      const w = c.replace(/^\d+\s*/, '').replace(/\bLOTE.*$/, '').trim().split(' ').filter(Boolean);
      return w[0] ?? '';
    };
    let itens = (exp.itens as Array<{ descricao?: string; cor?: string | null; quantidade?: number; grade?: Record<string, number> | null }> | null) ?? [];
    if (!itens.length && exp.pedidoId) {
      const ped = await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true } });
      itens = (ped?.itens ?? []).map((it) => ({ descricao: it.descricao, cor: it.cor, quantidade: it.quantidade, grade: (it.grade as Record<string, number> | null) }));
    }
    type EspVal = { descricao: string; cor: string | null; tamanho: string; esperado: number };
    const esp = new Map<string, EspVal>();
    for (const it of itens) {
      const desc = it.descricao ?? '';
      const ck = corKey(it.cor);
      const grade = it.grade && typeof it.grade === 'object' ? it.grade : null;
      if (grade && Object.keys(grade).length) {
        for (const [t, q] of Object.entries(grade)) {
          const k = norm(desc) + '|' + ck + '|' + norm(t);
          const cur = esp.get(k) ?? { descricao: desc, cor: it.cor ?? null, tamanho: t, esperado: 0 };
          cur.esperado += Number(q) || 0; esp.set(k, cur);
        }
      } else {
        const k = norm(desc) + '|' + ck + '|';
        const cur = esp.get(k) ?? { descricao: desc, cor: it.cor ?? null, tamanho: '—', esperado: 0 };
        cur.esperado += Number(it.quantidade) || 0; esp.set(k, cur);
      }
    }
    type ConfVal = { descricao: string; cor: string | null; tamanho: string; qtd: number };
    const conf = new Map<string, ConfVal>();
    for (const c of caixas) for (const l of (c.conteudo ?? [])) {
      const k = norm(l.descricao) + '|' + corKey(l.cor) + '|' + norm(l.tamanho);
      const cur = conf.get(k) ?? { descricao: l.descricao ?? '', cor: l.cor ?? null, tamanho: l.tamanho ?? '—', qtd: 0 };
      cur.qtd += Number(l.qtd) || 0; conf.set(k, cur);
    }
    const chaves = new Set<string>([...esp.keys(), ...conf.keys()]);
    const grade = [...chaves].map((k) => {
      const e = esp.get(k);
      const cf = conf.get(k);
      const [d, , t] = k.split('|');
      const esperado = e?.esperado ?? 0;
      const conferido = cf?.qtd ?? 0;
      return { descricao: e?.descricao ?? cf?.descricao ?? d, cor: e?.cor ?? cf?.cor ?? null, tamanho: e?.tamanho ?? cf?.tamanho ?? (t || '—'), esperado, conferido, falta: Math.max(0, esperado - conferido) };
    }).sort((a, b) => (a.descricao === b.descricao ? a.tamanho.localeCompare(b.tamanho, 'pt', { numeric: true }) : a.descricao.localeCompare(b.descricao)));

    // Instruções de entrega/etiquetagem do pedido (padrão do cliente) — o packing confere na tela.
    const instrucoesEntrega = exp.pedidoId
      ? (await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, select: { instrucoesEntrega: true } }))?.instrucoesEntrega ?? null
      : null;

    return {
      numero: exp.numero,
      codBip: String(exp.numero).replace(/[^A-Za-z0-9]/g, '').toUpperCase(), // código da etiqueta MASTER
      esperadas: exp.pecas, conferidas: exp.pecasConferidas,
      status: exp.conferenciaStatus, nf: exp.nf, dataSaida: exp.dataSaida,
      transportadora: exp.transportadora,
      rastreioTransp: exp.rastreioTransp,
      rastreioUrl: ExpedicoesService.urlRastreio(exp.rastreioTransp, exp.transportadora),
      caixas, totalCaixas: caixas.length, caixasConferidas: caixas.filter((c) => c.conferida).length,
      grade, instrucoesEntrega,
      // A soma dos volumes tem de bater com o conferido. Quando não bate, a peça
      // some de dentro de um volume sem ninguém ver — a tela passa a dizer isso.
      pecasNosVolumes: caixas.reduce((s, c) => s + (Number(c.pecas) || 0), 0),
      divergenciaVolumes: exp.pecasConferidas - caixas.reduce((s, c) => s + (Number(c.pecas) || 0), 0),
    };
  }

  /**
   * TRAVA anti-excedente: recusa uma bipagem (peça, kit ou caixa) que faça o
   * CONFERIDO passar do ESPERADO do pedido — por TAMANHO (quando há grade) e pelo
   * TOTAL do item. Vale para os 3 caminhos, fechando o buraco de kit/caixa que
   * antes deixava conferir a mais (ex.: 88 de um tamanho que só pedia 70).
   */
  private async travaExcedente(
    tx: Prisma.TransactionClient,
    exp: Expedicao,
    adicoes: Array<{ descricao?: string | null; cor?: string | null; tamanho?: string | null; qtd: number }>,
    boxExcluir: number | null,
  ) {
    if (!adicoes.length) return;
    const norm = (s: unknown) => String(s ?? '').trim().toUpperCase();
    // Chave de cor estável (código numérico ou 1ª palavra) — Cinza ≠ Verde.
    const corKey = (s: unknown) => {
      const c = norm(s);
      const code = (c.match(/^\d+/) || [])[0];
      if (code) return code;
      const w = c.replace(/^\d+\s*/, '').replace(/\bLOTE.*$/, '').trim().split(' ').filter(Boolean);
      return w[0] ?? '';
    };
    // Item identificado por descrição + COR (para não misturar cores).
    const itemKey = (desc: unknown, cor: unknown) => norm(desc) + '¦' + corKey(cor);

    // Esperado (snapshot da expedição; se vazio, cai no pedido de origem).
    let itens = (exp.itens as Array<{ descricao?: string; cor?: string | null; quantidade?: number; grade?: Record<string, number> | null }> | null) ?? [];
    if (!itens.length && exp.pedidoId) {
      const ped = await tx.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true } });
      itens = (ped?.itens ?? []).map((it) => ({ descricao: it.descricao, cor: it.cor, quantidade: it.quantidade, grade: it.grade as Record<string, number> | null }));
    }
    if (!itens.length) return; // sem base (texto livre) — não bloqueia

    const espSize = new Map<string, number>(); // itemKey|TAM -> esperado
    const espTotal = new Map<string, number>(); // itemKey -> esperado total
    const comGrade = new Set<string>();
    for (const it of itens) {
      const ik = itemKey(it.descricao, it.cor);
      const grade = it.grade && typeof it.grade === 'object' ? it.grade : null;
      if (grade && Object.keys(grade).length) {
        comGrade.add(ik);
        for (const [t, q] of Object.entries(grade)) {
          espSize.set(ik + '|' + norm(t), (espSize.get(ik + '|' + norm(t)) ?? 0) + (Number(q) || 0));
          espTotal.set(ik, (espTotal.get(ik) ?? 0) + (Number(q) || 0));
        }
      } else {
        espTotal.set(ik, (espTotal.get(ik) ?? 0) + (Number(it.quantidade) || 0));
      }
    }

    // Conferido atual (conteúdo das caixas), excluindo a caixa que está sendo bipada.
    const caixas = (exp.caixas as Array<{ numero: number; conteudo?: CaixaLinha[] }> | null) ?? [];
    const confSize = new Map<string, number>();
    const confTotal = new Map<string, number>();
    for (const c of caixas) {
      if (boxExcluir != null && c.numero === boxExcluir) continue;
      for (const l of c.conteudo ?? []) {
        const ik = itemKey(l.descricao, l.cor);
        confSize.set(ik + '|' + norm(l.tamanho), (confSize.get(ik + '|' + norm(l.tamanho)) ?? 0) + (Number(l.qtd) || 0));
        confTotal.set(ik, (confTotal.get(ik) ?? 0) + (Number(l.qtd) || 0));
      }
    }

    // Agrega o que está entrando agora.
    const addSize = new Map<string, number>();
    const addTotal = new Map<string, number>();
    for (const a of adicoes) {
      const ik = itemKey(a.descricao, a.cor);
      addSize.set(ik + '|' + norm(a.tamanho), (addSize.get(ik + '|' + norm(a.tamanho)) ?? 0) + (Number(a.qtd) || 0));
      addTotal.set(ik, (addTotal.get(ik) ?? 0) + (Number(a.qtd) || 0));
    }

    const nomeDe = (ik: string) => ik.split('¦')[0];
    // Cap por TOTAL do item (por cor).
    for (const [ik, add] of addTotal) {
      const expT = espTotal.get(ik) ?? 0;
      if (expT <= 0) continue; // descrição/cor fora da base — a trava de "fora do pedido" cuida
      const jaT = confTotal.get(ik) ?? 0;
      if (jaT + add > expT) {
        throw new BadRequestException(`Quantidade acima do pedido para "${nomeDe(ik)}": pedido ${expT}, já conferido ${jaT}. Não bipe a mais.`);
      }
    }
    // Cap por TAMANHO (itens com grade), por cor.
    for (const [k, add] of addSize) {
      const ik = k.slice(0, k.lastIndexOf('|'));
      if (add <= 0 || !comGrade.has(ik)) continue;
      const tam = k.slice(k.lastIndexOf('|') + 1) || '—';
      const expS = espSize.get(k) ?? 0;
      const jaS = confSize.get(k) ?? 0;
      if (jaS + add > expS) {
        // Tamanho que o pedido NÃO pede neste item, mas pede em OUTRO: quase
        // sempre é etiqueta gerada no produto errado (dois produtos de nome
        // parecido, tipo "GOLA CARECA" e "GOLA CARECA MC"), não excedente.
        // Dizer isso aqui poupa caçar o motivo item por item.
        if (expS === 0) {
          const ondeTem = [...espSize.entries()]
            .filter(([k2, q]) => q > 0 && k2 !== k && k2.slice(k2.lastIndexOf('|') + 1) === tam)
            .map(([k2]) => nomeDe(k2.slice(0, k2.lastIndexOf('|'))));
          if (ondeTem.length) {
            throw new BadRequestException(
              `"${nomeDe(ik)}" não tem tamanho ${tam} neste pedido — quem tem ${tam} é "${[...new Set(ondeTem)].join('" / "')}". `
              + 'A etiqueta provavelmente foi gerada no produto errado: confira o produto da etiqueta antes de bipar.',
            );
          }
        }
        throw new BadRequestException(`Tamanho ${tam} de "${nomeDe(ik)}" acima do pedido: previsto ${expS}, já conferido ${jaS}. Não bipe a mais.`);
      }
    }
  }

  /** Bipa uma peça unitária (ou um kit) na conferência de expedição. Idempotente para kits.
   *  Quando `caixaAtual` é informado, a peça bipada é alocada NESSA caixa — o sistema
   *  monta o conteúdo/quantidade de cada caixa conforme a bipagem, sem digitar manualmente. */
  async conferir(id: number, empresaId: number, codigoRaw: string, usuario: string, caixaAtual?: number, tipoVolume?: string) {
    const codigo = this.extrairCodigo(codigoRaw);
    if (!codigo) throw new BadRequestException('Bipe um código válido.');
    // A CONFERÊNCIA é o ponto mais sensível a latência do sistema: alguém parado
    // bipando peça a peça. Cada ida ao banco aqui é tempo de espera multiplicado
    // pelo número de peças da caixa — por isso o caminho é enxuto de propósito.
    // (Antes havia um getExp aqui que carregava a MESMA expedição que a transação
    // carrega de novo logo abaixo: 2 consultas jogadas fora em cada bipe.)
    // Tudo dentro de uma transação com LOCK da linha da expedição (FOR UPDATE): dois
    // bips concorrentes do MESMO código são serializados — o 2º já vê o 1º gravado e é
    // recusado ("já conferido"), em vez de contar duas vezes.
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Expedicao" WHERE id = ${id} FOR UPDATE`;
      const exp = await tx.expedicao.findUnique({ where: { id } });
      if (!exp) throw new NotFoundException(`Expedição ${id} não encontrada.`);
      // Posse (empresa) conferida aqui dentro, com a linha já em mãos.
      const dono = await tx.cliente.findUnique({ where: { id: exp.clienteId }, select: { empresaId: true } });
      if (!dono || dono.empresaId !== empresaId) throw new NotFoundException(`Expedição ${id} não encontrada.`);
      if (exp.conferenciaStatus === 'despachado') throw new ConflictException('Expedição já despachada — não é possível conferir.');
      const esperadas = exp.pecas;
      const conferidos = ((exp.conferidos as string[] | null) ?? []).slice();
      // Idempotência: cada código único (etiqueta unitária ou kit) conta uma vez.
      if (conferidos.includes(codigo)) {
        return { ja: true, mensagem: `${codigo} já foi conferido.`, conferidas: exp.pecasConferidas, esperadas, status: exp.conferenciaStatus };
      }
      // ETIQUETA MASTER (o próprio número da expedição, ex.: "EXP0155"). Quem está
      // na bancada tem UM leitor e UM campo: bipa as peças e, no fim, a master —
      // e a própria mensagem de conclusão manda fazer isso ("Libere a etiqueta
      // master e despache"). Recusar com "não reconhecida" mandava a pessoa
      // procurar um botão no rodapé do modal. Agora a master FECHA a conferência.
      if (codigo.replace(/[^A-Za-z0-9]/g, '').toUpperCase() === String(exp.numero).replace(/[^A-Za-z0-9]/g, '').toUpperCase()) {
        const faltam = esperadas - exp.pecasConferidas;
        if (faltam > 0) {
          throw new BadRequestException(
            `Etiqueta master de ${exp.numero}: ainda faltam ${faltam} peça(s) (${exp.pecasConferidas}/${esperadas}). Bipe as peças antes de fechar.`,
          );
        }
        if (exp.conferenciaStatus !== 'conferida') {
          await tx.expedicao.update({
            where: { id },
            data: { conferenciaStatus: 'conferida', conferidoPor: usuario, conferidoEm: new Date() },
          });
        }
        return {
          ja: false, completou: true, master: true,
          mensagem: `Conferência de ${exp.numero} concluída (${esperadas} pç). Escolha o canal de envio e despache.`,
          conferidas: exp.pecasConferidas, esperadas, status: 'conferida', alerta: null,
        };
      }

      let add = 1;
      let detalhe = codigo;
      let caixasUpd: Prisma.InputJsonValue | undefined;
      let itemInfo: { descricao: string; cor: string | null; tamanho: string | null } | null = null;
      let alerta: string | null = null;
      // Peças que esta bipagem adiciona (p/ a trava anti-excedente por tamanho/total).
      const adicoes: Array<{ descricao?: string | null; cor?: string | null; tamanho?: string | null; qtd: number }> = [];
      let boxExcluir: number | null = null;
      // Peça de conjunto bipada sem o par: a etiqueta sai do estoque e fica na
      // caixa, mas o conjunto só conta quando a outra peça chegar.
      let aguardandoPar = false;
      let fechouConjunto = false;
      // Conteúdo da caixa CASADO com a linha do pedido (p/ o "Montar caixas" já vir preenchido).
      let boxDescricao: string | null = null;
      let boxCor: string | null = null;
      let boxTam: string | null = null;
      if (/-CX\d+$/i.test(codigo)) {
        // Bipou uma CAIXA: confere todas as peças dela de uma vez.
        const caixas = ((exp.caixas as Array<{ numero: number; pecas: number; conferida?: boolean; conteudo?: CaixaLinha[] }> | null) ?? []).slice();
        const prefixo = String(exp.numero).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
        const n = Number(/-CX(\d+)$/i.exec(codigo)?.[1] ?? 0);
        const box = caixas.find((c) => c.numero === n && codigo.toUpperCase() === `${prefixo}-CX${c.numero}`);
        if (!box) throw new NotFoundException(`Caixa ${codigo} não pertence a esta expedição.`);
        add = box.pecas || 0;
        detalhe = `Caixa ${n} (${add} pç)`;
        // Valida o conteúdo desta caixa contra o restante do pedido (exclui ela da base).
        for (const l of box.conteudo ?? []) adicoes.push({ descricao: l.descricao, cor: l.cor, tamanho: l.tamanho, qtd: Number(l.qtd) || 0 });
        boxExcluir = n;
        box.conferida = true;
        caixasUpd = caixas as unknown as Prisma.InputJsonValue;
      } else if (/^KIT-/i.test(codigo)) {
        const kit = await tx.kit.findUnique({ where: { codigo } });
        if (!kit || kit.empresaId !== empresaId) throw new NotFoundException(`Kit ${codigo} não encontrado.`);
        add = kit.jogos || 1; detalhe = `${codigo} (${add} pç)`;
        itemInfo = { descricao: kit.modelo ?? codigo, cor: kit.cor ?? null, tamanho: kit.tamanho ?? null };
        adicoes.push({ descricao: kit.modelo ?? codigo, cor: kit.cor ?? null, tamanho: kit.tamanho ?? null, qtd: add });
      } else {
        // Só conta se a etiqueta resolver numa UNIDADE real — bloqueia leitura grudada,
        // fragmento ou código digitado errado (que antes viravam "peça fantasma").
        const un = await tx.unidadeEstoque.findFirst({ where: { codigo, empresaId } });
        if (!un) throw new BadRequestException(`Etiqueta "${codigo}" não reconhecida. Bipe a etiqueta da peça, do kit ou da caixa.`);

        // ===== NÃO deixa bipar peça FORA do pedido (evita retrabalho) =====
        // Só valida por produto quando o pedido tem itens VINCULADOS a produtos
        // (produtoId). Pedidos de texto livre (ML/importados/soltos) não dá pra
        // validar por código — aí libera a bipagem usando os dados da própria peça.
        const snapItens = (exp.itens as Array<{ produtoId: number | null; descricao?: string; cor: string | null; grade?: Record<string, number> | null }> | null) ?? [];
        if (snapItens.length) {
          const temVinculo = snapItens.some((it) => it.produtoId != null);
          // Produtos EQUIVALENTES: a etiqueta pode ter um código (ex.: CAL-003) e o
          // pedido outro (CAL-004). Resolve o "produto principal" dos dois e casa por ele.
          const idsProd = [un.produtoId, ...snapItens.map((it) => it.produtoId)].filter((x): x is number => x != null);
          const equivRows = idsProd.length ? await tx.produto.findMany({ where: { id: { in: idsProd } }, select: { id: true, equivalenteId: true } }) : [];
          const equivMap = new Map(equivRows.map((r) => [r.id, r.equivalenteId ?? r.id]));
          const canon = (pid: number | null | undefined) => (pid == null ? null : (equivMap.get(pid) ?? pid));
          // Sem produto dos dois lados, casa pela descrição (null === null jogava tudo na 1ª linha).
          const linhaDireta = casarLinhaDaPeca(snapItens, un, canon, (a, b) => this.corCombina(a, b));
          // Não casou direto: pode ser a POLO ou a CALÇA de uma linha de CONJUNTO.
          const conj = !linhaDireta && temVinculo
            ? await this.deltaConjunto(tx, empresaId, snapItens, un, conferidos, 'bipar')
            : null;
          if (conj) {
            add = conj.add;
            if (!add) aguardandoPar = true; else fechouConjunto = true;
          }
          const linha = linhaDireta ?? conj?.linha ?? null;
          if (!linha && temVinculo) {
            // Dois pedidos do MESMO cliente conferindo ao mesmo tempo é o normal
            // aqui, e aí pegar o fardo errado é questão de tempo. Dizer DE QUAL
            // expedição a peça é poupa procurar: foi assim que a EXP-0119 recebeu
            // um jaleco separado para a EXP-0141.
            const dona = await this.expedicaoDaPeca(tx, un, id);
            throw new BadRequestException(
              `"${un.descricao ?? codigo}${un.cor ? ' · ' + un.cor : ''}${un.tamanho ? ' · ' + un.tamanho : ''}" não faz parte deste pedido (${exp.numero}).`
              + (dona ? ` Esta peça está separada para a ${dona}. Devolva o volume e bipe as peças desta expedição.` : ' Não bipe peças de fora.'),
            );
          }
          // Casa o conteúdo da caixa com a linha do pedido (ou com a própria peça, se texto livre).
          const tNorm = this.normTamanho(un.tamanho);
          boxDescricao = linha?.descricao ?? un.descricao ?? codigo;
          boxCor = linha?.cor ?? un.cor ?? null;
          boxTam = conj ? conj.tamanho : tNorm;
        }
        // Adição desta peça — a trava anti-excedente (por tamanho e total) roda abaixo.
        // Peça de conjunto sem o par ainda não soma nada (add = 0).
        if (add > 0) adicoes.push({ descricao: boxDescricao ?? un.descricao ?? codigo, cor: boxCor ?? un.cor, tamanho: boxTam ?? un.tamanho, qtd: add });

        if (un.status !== 'despachado') {
          await tx.unidadeEstoque.update({ where: { id: un.id }, data: { status: 'despachado', expedicaoId: id, saidaEm: new Date() } });
          detalhe = `${codigo} (baixa estoque)`;
        }
        // SEGUNDA LINHA: a peça conta (ela é real e está indo), mas quem está bipando
        // tem de saber antes de fechar a caixa. Avisar vale mais do que bloquear —
        // às vezes a venda É de segunda, e travar aqui pararia a expedição inteira.
        if (un.qualidade === 'segunda') {
          alerta = `⚠️ ${codigo} é peça de SEGUNDA LINHA${un.defeito ? ` (${un.defeito})` : ''}. Confirme se este pedido aceita segunda linha antes de fechar a caixa.`;
        }
        itemInfo = { descricao: un.descricao ?? codigo, cor: un.cor ?? null, tamanho: un.tamanho ?? null };
      }

      // TRAVA: não deixa conferir MAIS do que o pedido pede (por tamanho e por total).
      await this.travaExcedente(tx, exp, adicoes, boxExcluir);

      // Alocação por caixa (montagem via bipagem): a peça bipada entra na CAIXA ATUAL,
      // agregando conteúdo (descrição · cor · tamanho) e somando as peças da caixa.
      // Toda peça contada SEMPRE cai numa caixa — se o nº não vier, usa a caixa atual
      // (a última existente) ou a 1 — assim a soma das caixas nunca diverge do total.
      if (!/-CX\d+$/i.test(codigo)) {
        type Cx = { numero: number; pecas: number; conteudo?: CaixaLinha[]; codigos?: string[]; peso?: number | null; conferida?: boolean; viaBip?: boolean; tipo?: string };
        const cx = ((exp.caixas as Cx[] | null) ?? []).slice();
        const nCaixa = Math.floor(Number(caixaAtual) || 0) || (cx.length ? Math.max(...cx.map((c) => c.numero)) : 1);
        let box = cx.find((c) => c.numero === nCaixa);
        if (!box) { box = { numero: nCaixa, pecas: 0, conteudo: [], codigos: [], viaBip: true, tipo: normTipoVolume(tipoVolume) }; cx.push(box); }
        if (!box.tipo) box.tipo = normTipoVolume(tipoVolume);
        // TRAVA de LIMITE por volume master: fardo 100 / caixa 50.
        const capVol = limiteDoVolume(box.tipo);
        if ((box.pecas ?? 0) + add > capVol) {
          throw new BadRequestException(`Volume ${nCaixa} (${box.tipo}) atingiu o limite de ${capVol} peças${add > 1 ? ` (tentou +${add})` : ''}. Clique “➕ Nova caixa”/aponte outro volume para continuar.`);
        }
        box.conteudo = box.conteudo ?? [];
        box.codigos = box.codigos ?? [];
        // Preferir a descrição/cor/tamanho da LINHA DO PEDIDO (casa com o "Montar caixas").
        const d = boxDescricao ?? itemInfo?.descricao ?? codigo;
        const co = boxCor ?? itemInfo?.cor ?? null;
        const ta = boxTam ?? (itemInfo ? this.normTamanho(itemInfo.tamanho) : null);
        const linha = box.conteudo.find((l) => (l.descricao ?? '') === (d ?? '') && (l.cor ?? '') === (co ?? '') && (l.tamanho ?? '') === (ta ?? ''));
        if (linha) linha.qtd = (linha.qtd ?? 0) + add; else if (add > 0) box.conteudo.push({ descricao: d, cor: co, tamanho: ta, qtd: add });
        box.pecas = (box.pecas ?? 0) + add;
        box.codigos.push(codigo);
        box.viaBip = true;
        cx.sort((a, b) => a.numero - b.numero);
        caixasUpd = cx as unknown as Prisma.InputJsonValue;
        detalhe += ` → Caixa ${nCaixa}`;
        if (aguardandoPar) detalhe += ' · aguardando o par para fechar o conjunto';
        else if (fechouConjunto) detalhe += ' · fechou 1 conjunto';
      }

      conferidos.push(codigo);
      const novas = Math.min(esperadas, exp.pecasConferidas + add);
      const completou = novas >= esperadas;
      await tx.expedicao.update({
        where: { id },
        data: { pecasConferidas: novas, conferidos, conferenciaStatus: completou ? 'conferida' : 'conferindo', conferidoPor: usuario, ...(completou ? { conferidoEm: new Date() } : {}), ...(caixasUpd ? { caixas: caixasUpd } : {}) },
      });
      return {
        ja: false,
        mensagem: completou ? `Conferência concluída! ${novas}/${esperadas}. Libere a etiqueta master e despache.` : `Conferido: ${detalhe}. ${novas}/${esperadas}.`,
        conferidas: novas, esperadas, status: completou ? 'conferida' : 'conferindo', completou,
        alerta,
      };
    }, { maxWait: 15_000, timeout: 30_000 });
  }

  /** Zera a conferência: reverte as unidades bipadas (voltam ao estoque) e limpa as
   *  caixas montadas por bipagem — p/ recomeçar a conferência do zero. */
  async zerarConferencia(id: number, empresaId: number) {
    const exp = await this.getExp(id, empresaId);
    if (exp.conferenciaStatus === 'despachado') throw new ConflictException('Expedição já despachada — não é possível zerar a conferência.');
    await this.prisma.unidadeEstoque.updateMany({ where: { expedicaoId: id, status: 'despachado' }, data: { status: 'reservado', expedicaoId: null, saidaEm: null } });
    // Mantém caixas montadas MANUALMENTE (não via bipagem); as viaBip são recriadas ao rebipar.
    const caixas = ((exp.caixas as Array<{ viaBip?: boolean }> | null) ?? []).filter((c) => !c.viaBip);
    await this.prisma.expedicao.update({
      where: { id },
      data: { pecasConferidas: 0, conferidos: [], conferenciaStatus: 'pendente', conferidoPor: null, conferidoEm: null, caixas: caixas as unknown as Prisma.InputJsonValue },
    });
    return { ok: true, mensagem: 'Conferência zerada. Bipe novamente do início.' };
  }

  /** Zera UMA caixa: devolve só as peças dela ao estoque e some com a caixa, mantendo as demais. */
  async zerarCaixa(id: number, empresaId: number, numeroCaixa: number) {
    const exp = await this.getExp(id, empresaId);
    if (exp.conferenciaStatus === 'despachado') throw new ConflictException('Expedição já despachada — não é possível alterar as caixas.');
    type Cx = { numero: number; pecas: number; conteudo?: CaixaLinha[]; codigos?: string[]; viaBip?: boolean; conferida?: boolean };
    const caixas = ((exp.caixas as Cx[] | null) ?? []).slice().sort((a, b) => a.numero - b.numero);
    const idx = caixas.findIndex((c) => c.numero === numeroCaixa);
    if (idx < 0) throw new NotFoundException(`Caixa ${numeroCaixa} não encontrada nesta expedição.`);
    const box = caixas[idx];
    const conferidos = ((exp.conferidos as string[] | null) ?? []).slice();
    // Códigos da caixa: usa os gravados; caixa antiga (sem `codigos`) → reconstrói pela
    // fatia sequencial de `conferidos` (assume que as caixas foram preenchidas em ordem).
    let codigos = box.codigos ?? [];
    if (!codigos.length && (box.pecas || 0) > 0) {
      const offset = caixas.slice(0, idx).reduce((s, c) => s + (c.pecas || 0), 0);
      codigos = conferidos.slice(offset, offset + (box.pecas || 0));
    }
    if (codigos.length) {
      await this.prisma.unidadeEstoque.updateMany({ where: { codigo: { in: codigos }, expedicaoId: id, status: 'despachado' }, data: { status: 'reservado', expedicaoId: null, saidaEm: null } });
    }
    const rem = new Set(codigos);
    const novosConferidos = conferidos.filter((c) => !rem.has(c));
    const novasCaixas = caixas.filter((c) => c.numero !== numeroCaixa);
    const novasPecas = Math.max(0, (exp.pecasConferidas || 0) - (box.pecas || 0));
    await this.prisma.expedicao.update({
      where: { id },
      data: {
        caixas: novasCaixas as unknown as Prisma.InputJsonValue,
        conferidos: novosConferidos,
        pecasConferidas: novasPecas,
        conferenciaStatus: novasPecas >= exp.pecas ? 'conferida' : novasPecas > 0 ? 'conferindo' : 'pendente',
        ...(novasPecas < exp.pecas ? { conferidoEm: null } : {}),
      },
    });
    return { ok: true, mensagem: `Caixa ${numeroCaixa} zerada — ${box.pecas || 0} peça(s) devolvida(s) ao estoque.`, conferidas: novasPecas };
  }

  /**
   * DEVOLVE uma peça (ou kit) já conferido: tira da caixa em que está, volta ao
   * estoque e decrementa a contagem — para o operador RE-BIPAR na caixa certa.
   * Ex.: passou tudo na Caixa 1 e esqueceu a Caixa 2 — bipa a peça aqui e depois
   * bipa de novo com a "Caixa atual" apontando para a 2.
   */
  async devolverPeca(id: number, empresaId: number, codigoRaw: string, usuario: string) {
    const codigo = this.extrairCodigo(codigoRaw);
    if (!codigo) throw new BadRequestException('Bipe a peça que deseja devolver.');
    if (/-CX\d+$/i.test(codigo)) {
      throw new BadRequestException('Para uma CAIXA inteira use “Zerar caixa”. Aqui devolve-se peça a peça (ou kit).');
    }
    await this.getExp(id, empresaId);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Expedicao" WHERE id = ${id} FOR UPDATE`;
      const exp = await tx.expedicao.findUnique({ where: { id } });
      if (!exp) throw new NotFoundException(`Expedição ${id} não encontrada.`);
      if (exp.conferenciaStatus === 'despachado') throw new ConflictException('Expedição já despachada — não é possível devolver peças.');

      const conferidos = ((exp.conferidos as string[] | null) ?? []).slice();
      if (!conferidos.includes(codigo)) {
        throw new BadRequestException(`"${codigo}" não está conferido nesta expedição — nada a devolver.`);
      }

      // Descobre quantas peças esse código representa e a linha (desc·cor·tam).
      let add = 1;
      let linhaDesc: string | null = null, linhaCor: string | null = null, linhaTam: string | null = null;
      if (/^KIT-/i.test(codigo)) {
        const kit = await tx.kit.findUnique({ where: { codigo } });
        add = kit?.jogos || 1;
        linhaDesc = kit?.modelo ?? codigo; linhaCor = kit?.cor ?? null; linhaTam = this.normTamanho(kit?.tamanho);
      } else {
        const un = await tx.unidadeEstoque.findFirst({ where: { codigo, empresaId } });
        // Casa com a linha do pedido (mesma regra da bipagem) p/ acertar o conteúdo da caixa.
        const snapItens = (exp.itens as Array<{ produtoId: number | null; descricao?: string; cor: string | null }> | null) ?? [];
        const linha = un ? snapItens.find((it) => it.produtoId === un.produtoId && this.corCombina(it.cor, un.cor)) : undefined;
        // Peça de CONJUNTO: devolver a polo desfaz 1 conjunto só se ela fechava um par.
        const conj = un && !linha ? await this.deltaConjunto(tx, empresaId, snapItens, un, conferidos, 'devolver') : null;
        if (conj) add = conj.add;
        const linhaUsada = linha ?? conj?.linha ?? undefined;
        linhaDesc = linhaUsada?.descricao ?? un?.descricao ?? codigo;
        linhaCor = linhaUsada?.cor ?? un?.cor ?? null;
        linhaTam = conj ? conj.tamanho : this.normTamanho(un?.tamanho);
        // Devolve a unidade ao estoque (reservado) p/ poder rebipar.
        if (un) {
          await tx.unidadeEstoque.updateMany({ where: { id: un.id, status: 'despachado' }, data: { status: 'reservado', expedicaoId: null, saidaEm: null } });
        }
      }

      // Tira o código da caixa que o contém e ajusta pecas/conteudo.
      type Cx = { numero: number; pecas: number; conteudo?: CaixaLinha[]; codigos?: string[]; conferida?: boolean; viaBip?: boolean };
      const caixas = ((exp.caixas as Cx[] | null) ?? []).slice();
      const box = caixas.find((c) => (c.codigos ?? []).includes(codigo));
      let ondeCaixa: number | null = null;
      if (box) {
        ondeCaixa = box.numero;
        box.codigos = (box.codigos ?? []).filter((c) => c !== codigo);
        const nt = (s: unknown) => String(s ?? '').trim().toUpperCase();
        const acharLinha = (c: Cx) => (c.conteudo ?? []).find((l) => nt(l.descricao) === nt(linhaDesc) && nt(l.tamanho) === nt(linhaTam) && nt(l.cor) === nt(linhaCor))
          || (c.conteudo ?? []).find((l) => nt(l.descricao) === nt(linhaDesc) && nt(l.tamanho) === nt(linhaTam));
        // O conjunto desfeito pode ter sido contado em OUTRA caixa (a polo numa,
        // a calça noutra): tira de onde ele estiver.
        const alvo = add > 0 ? (acharLinha(box) ? box : caixas.find((c) => acharLinha(c)) ?? box) : null;
        if (alvo) {
          alvo.pecas = Math.max(0, (alvo.pecas ?? 0) - add);
          const linha = acharLinha(alvo);
          if (linha) { linha.qtd = Math.max(0, (linha.qtd ?? 0) - add); }
          alvo.conteudo = (alvo.conteudo ?? []).filter((l) => (l.qtd ?? 0) > 0);
          alvo.conferida = false;
        }
        // Caixa vazia (sem peça contada e sem etiqueta) sai da lista.
        for (const c of [box, alvo]) {
          if (!c || !caixas.includes(c)) continue;
          const vazia = (c.pecas ?? 0) <= 0 && !(c.conteudo ?? []).length && !(c.codigos ?? []).length;
          if (vazia) caixas.splice(caixas.indexOf(c), 1);
          else c.conferida = false; // reabre a caixa (mudou o conteúdo)
        }
      }

      const novosConferidos = conferidos.filter((c) => c !== codigo);
      const novasPecas = Math.max(0, (exp.pecasConferidas || 0) - add);
      await tx.expedicao.update({
        where: { id },
        data: {
          conferidos: novosConferidos,
          pecasConferidas: novasPecas,
          caixas: caixas as unknown as Prisma.InputJsonValue,
          conferenciaStatus: novasPecas >= exp.pecas ? 'conferida' : novasPecas > 0 ? 'conferindo' : 'pendente',
          conferidoPor: usuario,
          ...(novasPecas < exp.pecas ? { conferidoEm: null } : {}),
        },
      });
      return {
        ok: true,
        mensagem: `${codigo} devolvido${ondeCaixa ? ` da Caixa ${ondeCaixa}` : ''} (${add} pç). Aponte a “Caixa atual” e bipe de novo. ${novasPecas}/${exp.pecas}.`,
        conferidas: novasPecas, esperadas: exp.pecas, caixa: ondeCaixa,
      };
    }, { maxWait: 15_000, timeout: 30_000 });
  }

  /**
   * Troca o TIPO de um volume já existente (caixa ↔ fardo) na conferência —
   * ex.: "reabrir a caixa e transformar em fardo p/ caber mais peças".
   * Não deixa virar um tipo cujo limite seja menor do que o já separado.
   */
  async definirTipoVolume(id: number, empresaId: number, numeroCaixa: number, tipoRaw: string) {
    const exp = await this.getExp(id, empresaId);
    if (exp.conferenciaStatus === 'despachado') throw new ConflictException('Expedição já despachada — não é possível alterar volumes.');
    const tipo = normTipoVolume(tipoRaw);
    const cap = limiteDoVolume(tipo);
    type Cx = { numero: number; pecas: number; tipo?: string };
    const caixas = ((exp.caixas as Cx[] | null) ?? []).slice();
    const box = caixas.find((c) => c.numero === numeroCaixa);
    if (!box) {
      // Ainda não existe esse volume (nada bipado nele) — o tipo será aplicado ao criar.
      return { ok: true, trocou: false, tipo, cap, semCaixa: true };
    }
    if ((box.pecas ?? 0) > cap) {
      throw new BadRequestException(`Volume ${numeroCaixa} tem ${box.pecas} peças — não cabe em ${tipo} (máx ${cap}). Tire peças antes de trocar.`);
    }
    box.tipo = tipo;
    await this.prisma.expedicao.update({ where: { id }, data: { caixas: caixas as unknown as Prisma.InputJsonValue } });
    return { ok: true, trocou: true, tipo, cap, numero: numeroCaixa };
  }

  /** Admin: conclui a conferência SEM bipar peça a peça — mas NÃO despacha.
   *  Fica "conferida"; o despacho (com a data de saída correta) é um passo à parte. */
  async conferirSemBip(id: number, empresaId: number) {
    const exp = await this.getExp(id, empresaId);
    if (exp.conferenciaStatus === 'despachado') throw new ConflictException('Expedição já despachada.');
    await this.prisma.expedicao.update({ where: { id }, data: { conferenciaStatus: 'conferida', pecasConferidas: exp.pecas } });
    return { ok: true, mensagem: 'Conferência concluída (sem bipar). Agora bipe a etiqueta MASTER para despachar e registrar a data de saída.' };
  }

  /** Despacha a mercadoria (só após a conferência): registra a data de saída ao cliente.
   *  A saída é liberada bipando a ETIQUETA MASTER da caixa (codigoMaster) — 2ª leitura da dupla conferência. */
  /**
   * Canais de envio homologados. A saída precisa dizer POR ONDE foi: sem isso não
   * há como cobrar entrega de ninguém depois nem achar a mercadoria em trânsito.
   */
  canaisEnvio(): string[] {
    return [...ExpedicoesService.CANAIS];
  }
  static readonly CANAIS = ['BRASPRESS', 'JAMEF', 'MELHOR ENVIO', 'LUCAS MOTOBOY', 'MOTORISTA DA EMPRESA'] as const;

  async despachar(id: number, empresaId: number, usuario: string, codigoMaster?: string, forcar = false, transportadora?: string, rastreio?: string) {
    const exp = await this.getExp(id, empresaId);
    if (exp.conferenciaStatus === 'despachado') return { ja: true, mensagem: 'Expedição já despachada.', dataSaida: exp.dataSaida };
    // Baixa direta do admin: marca tudo conferido e pula a 2ª leitura (etiqueta master).
    if (forcar) {
      if (exp.conferenciaStatus !== 'conferida') {
        await this.prisma.expedicao.update({ where: { id }, data: { conferenciaStatus: 'conferida', pecasConferidas: exp.pecas } });
      }
      codigoMaster = undefined;
    } else if (exp.conferenciaStatus !== 'conferida') {
      throw new ConflictException(`Conclua a conferência (${exp.pecasConferidas}/${exp.pecas}) antes de despachar.`);
    }
    // 2ª leitura: exige a etiqueta MASTER correta desta expedição.
    if (codigoMaster != null) {
      const master = String(exp.numero).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      const bip = this.extrairCodigo(codigoMaster).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (!bip) throw new BadRequestException('Bipe a etiqueta MASTER da caixa para despachar.');
      if (bip !== master) throw new BadRequestException(`Etiqueta master incorreta (${bip}). Bipe a etiqueta master desta expedição (${exp.numero}).`);
    }
    // Canal de envio é OBRIGATÓRIO no despacho — é o registro de por onde a
    // mercadoria saiu. Aceita o que já estava gravado na expedição.
    const canal = (transportadora ?? exp.transportadora ?? '').trim().toUpperCase();
    if (!canal) {
      throw new BadRequestException(
        `Informe por qual canal a mercadoria está sendo enviada: ${ExpedicoesService.CANAIS.join(' · ')}.`,
      );
    }
    if (!(ExpedicoesService.CANAIS as readonly string[]).includes(canal)) {
      throw new BadRequestException(
        `Canal "${canal}" não é homologado. Use um destes: ${ExpedicoesService.CANAIS.join(' · ')}.`,
      );
    }

    const now = new Date();
    // Rastreio do transportador quando ja vem na hora do despacho (costuma vir depois).
    const cod = String(rastreio ?? '').trim().toUpperCase().replace(/\s+/g, ' ').slice(0, 80);
    await this.prisma.expedicao.update({ where: { id }, data: { conferenciaStatus: 'despachado', status: 'Despachado', dataSaida: now, despachadoPor: usuario, transportadora: canal, ...(cod ? { rastreioTransp: cod, rastreioEm: now, rastreioPor: usuario } : {}) } });
    // Saiu pra entrega: define a etapa do pedido conforme o que já foi expedido.
    // Só marca CONCLUÍDO quando TODOS os itens foram totalmente expedidos e não há
    // mais expedições pendentes; caso contrário fica PARCIAL (falta expedir o resto).
    if (exp.pedidoId) {
      const pendentes = await this.prisma.expedicao.count({ where: { pedidoId: exp.pedidoId, id: { not: id }, conferenciaStatus: { not: 'despachado' } } });
      const itens = await this.prisma.pedidoItem.findMany({ where: { pedidoId: exp.pedidoId }, select: { quantidade: true, quantidadeExpedida: true } });
      const tudoExpedido = itens.length > 0 && itens.every((i) => (i.quantidadeExpedida ?? 0) >= i.quantidade);
      if (pendentes === 0 && tudoExpedido) {
        await this.prisma.pedido.update({ where: { id: exp.pedidoId }, data: { etapa: 'concluido', status: 'Concluído' } }).catch(() => undefined);
      } else {
        await this.prisma.pedido.update({ where: { id: exp.pedidoId }, data: { etapa: 'parcial', status: 'Expedição parcial' } }).catch(() => undefined);
      }
    }
    return { ja: false, mensagem: 'Mercadoria DESPACHADA. Data de saída registrada.', dataSaida: now };
  }

  /**
   * ESTORNA a expedição (volta a operação pro pedido de venda): reverte as
   * quantidades expedidas dos itens, apaga a expedição e devolve o pedido para
   * ser reexpedido (ex.: mandar só parcial). Bloqueia se já despachada.
   */
  async estornar(id: number, empresaId: number) {
    const exp = await this.getExp(id, empresaId);
    if (exp.conferenciaStatus === 'despachado') {
      throw new ConflictException(`Expedição ${exp.numero} já foi despachada — não é possível voltar pro pedido.`);
    }
    // Com NF ativa o faturamento pode ter gerado pedido-filho (desmembramento parcial).
    // Estornar aqui corromperia o abate — obriga a cancelar a NF primeiro (que reverte tudo).
    const nfAtiva = await this.prisma.notaFiscal.findFirst({ where: { expedicaoId: id, status: { in: ['pendente', 'autorizada', 'simulada'] } } });
    if (nfAtiva) throw new ConflictException(`Expedição ${exp.numero} tem a NF ${nfAtiva.numero} ativa — cancele a NF antes de estornar.`);
    const itens = (exp.itens as Array<{ pedidoItemId?: number; quantidade?: number; grade?: Record<string, number> | null }> | null) ?? [];
    await this.prisma.$transaction(async (tx) => {
      for (const s of itens) {
        if (!s.pedidoItemId) continue;
        const it = await tx.pedidoItem.findUnique({ where: { id: s.pedidoItemId } });
        if (!it) continue;
        let novaGrade: Record<string, number> | undefined;
        if (s.grade) {
          const jaG = (it.gradeExpedida as Record<string, number> | null) ?? {};
          novaGrade = { ...jaG };
          for (const [t, q] of Object.entries(s.grade)) novaGrade[t] = Math.max(0, Number(novaGrade[t] ?? 0) - Number(q));
        }
        const novaQtd = Math.max(0, (it.quantidadeExpedida ?? 0) - Number(s.quantidade || 0));
        await tx.pedidoItem.update({
          where: { id: s.pedidoItemId },
          data: { quantidadeExpedida: novaQtd, ...(novaGrade ? { gradeExpedida: novaGrade as unknown as Prisma.InputJsonValue } : {}) },
        });
      }
      // As peças bipadas nesta expedição ficaram "despachado" apontando para ela.
      // Apagar a expedição sem devolvê-las deixava etiquetas presas: a peça está
      // na fábrica, mas o sistema diz que saiu e não deixa bipar de novo (159
      // coletes e 6 camisetas do PV43 ficaram assim após o estorno de 03/11).
      // Voltam como RESERVADAS ao pedido, como no "zerar conferência".
      if (exp.pedidoId) {
        await tx.unidadeEstoque.updateMany({
          where: { expedicaoId: id, status: 'despachado', pedidoId: null },
          data: { pedidoId: exp.pedidoId },
        });
      }
      await tx.unidadeEstoque.updateMany({
        where: { expedicaoId: id, status: 'despachado' },
        data: { status: 'reservado', expedicaoId: null, saidaEm: null },
      });
      await tx.expedicao.delete({ where: { id } });
      if (exp.pedidoId) {
        const restam = await tx.expedicao.count({ where: { pedidoId: exp.pedidoId } });
        await tx.pedido.update({
          where: { id: exp.pedidoId },
          data: restam ? { status: 'Expedição parcial' } : { etapa: 'estoque', status: 'Pronto para expedição' },
        });
      }
    }, { maxWait: 15_000, timeout: 30_000 });
    return { ok: true, mensagem: `Expedição ${exp.numero} estornada — pedido liberado para reexpedir (parcial ou total).` };
  }

  /**
   * Etiquetas por peça do que AINDA FALTA conferir nesta expedição.
   *
   * A conferência só aceita etiqueta de peça REAL (UnidadeEstoque). Antes isto
   * imprimia códigos "EXP0217-001" que a bipagem recusava, e só até 500 peças.
   * Agora lê a conferência (esperado × já bipado, por produto/cor/tamanho) e,
   * para o que falta, nesta ordem:
   *   1. reimprime as peças já reservadas a este pedido (inclusive as que esta
   *      mesma tela gerou antes) — reimprimir não duplica nada: o código é o mesmo
   *      e a conferência conta cada código uma vez só;
   *   2. reimprime peças já etiquetadas e SEM pedido (reservadas, sem expedição)
   *      do mesmo produto/cor/tamanho, e as prende a este pedido — a peça existe,
   *      não se cria outra;
   *   3. só o que sobrar vira peça nova, reservada a este pedido.
   * Peça de prateleira (em estoque) e peça de outro pedido nunca entram.
   */
  async etiquetasUnitarias(id: number, empresaId: number, usuario = 'sistema') {
    const exp = await this.getExp(id, empresaId);
    if (exp.conferenciaStatus === 'despachado') throw new ConflictException(`${exp.numero} já foi despachada — não há peça a etiquetar.`);
    const conf = await this.conferencia(id, empresaId);
    const pedido = exp.pedidoId ? await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true, filial: true } }) : null;

    // Linhas esperadas (snapshot da expedição; se vazio, itens do pedido) com produtoId.
    type Linha = { produtoId: number | null; descricao: string; cor: string | null; grade: Record<string, number> | null; quantidade: number };
    let base = ((exp.itens as Array<Partial<Linha>> | null) ?? []).map((i) => ({
      produtoId: i.produtoId ?? null, descricao: String(i.descricao ?? ''), cor: i.cor ?? null,
      grade: i.grade && typeof i.grade === 'object' && Object.keys(i.grade).length ? i.grade : null, quantidade: Number(i.quantidade) || 0,
    }));
    if (!base.length) base = (pedido?.itens ?? []).map((i) => ({
      produtoId: i.produtoId, descricao: i.descricao, cor: i.cor, quantidade: i.quantidade,
      grade: (i.grade as Record<string, number> | null) && Object.keys(i.grade as object).length ? (i.grade as Record<string, number>) : null,
    }));
    if (!base.length) throw new BadRequestException('Sem itens nesta expedição para gerar etiquetas.');

    // Falta por (linha, tamanho), lida da grade da conferência.
    const norm = (v: unknown) => String(v ?? '').trim().toUpperCase();
    const faltaDe = (desc: string, cor: string | null, tam: string) => {
      const r = conf.grade.find((g) => norm(g.descricao) === norm(desc) && norm(g.tamanho) === norm(tam) && this.corCombina(cor, g.cor ?? cor));
      return r ? r.falta : 0;
    };
    const alvos: Array<{ produtoId: number | null; descricao: string; cor: string | null; tamanho: string; falta: number }> = [];
    for (const l of base) {
      if (l.grade) for (const t of Object.keys(l.grade)) { const fl = faltaDe(l.descricao, l.cor, t); if (fl > 0) alvos.push({ produtoId: l.produtoId, descricao: l.descricao, cor: l.cor, tamanho: norm(t), falta: fl }); }
      else { const fl = faltaDe(l.descricao, l.cor, '—'); if (fl > 0) alvos.push({ produtoId: l.produtoId, descricao: l.descricao, cor: l.cor, tamanho: '', falta: fl }); }
    }
    const totalFalta = alvos.reduce((a, x) => a + x.falta, 0);
    if (!totalFalta) throw new BadRequestException(`${exp.numero}: todas as peças já foram bipadas (${conf.conferidas}/${conf.esperadas}). Não há etiqueta a imprimir.`);
    if (totalFalta > 2000) throw new BadRequestException(`${totalFalta} peças faltando — gere em partes (máx. 2.000 por vez).`);

    // Candidatas: peças deste pedido ainda não bipadas + peças etiquetadas sem pedido.
    const prodIds = [...new Set(alvos.map((a) => a.produtoId).filter((x): x is number => x != null))];
    const candidatas = prodIds.length ? await this.prisma.unidadeEstoque.findMany({
      where: {
        empresaId, produtoId: { in: prodIds }, status: 'reservado', expedicaoId: null,
        OR: [{ pedidoId: exp.pedidoId ?? -1 }, { pedidoId: null }],
      },
      orderBy: [{ pedidoId: { sort: 'desc', nulls: 'last' } }, { codigo: 'asc' }],
      select: { id: true, codigo: true, produtoId: true, cor: true, tamanho: true, pedidoId: true },
    }) : [];
    const usadas = new Set<number>();
    const reimprimir: Array<{ id: number; codigo: string; alvo: (typeof alvos)[number]; prender: boolean }> = [];
    const criar: Array<{ alvo: (typeof alvos)[number]; qtd: number }> = [];
    for (const a of alvos) {
      let resta = a.falta;
      for (const u of candidatas) {
        if (!resta) break;
        if (usadas.has(u.id) || u.produtoId !== a.produtoId || this.normTamanho(u.tamanho) !== this.normTamanho(a.tamanho) || !this.corCombina(a.cor, u.cor)) continue;
        usadas.add(u.id); resta--;
        reimprimir.push({ id: u.id, codigo: u.codigo, alvo: a, prender: u.pedidoId == null });
      }
      if (resta > 0) criar.push({ alvo: a, qtd: resta });
    }

    // Grava: prende as sem pedido a este pedido; cria só o que sobrou.
    const produtos = prodIds.length ? await this.prisma.produto.findMany({ where: { id: { in: prodIds } }, select: { id: true, codigo: true, descricao: true, codigosPorTamanho: true } }) : [];
    const pMap = new Map(produtos.map((p) => [p.id, p]));
    const novas: Array<{ codigo: string; alvo: (typeof alvos)[number] }> = [];
    const prender = reimprimir.filter((r) => r.prender).map((r) => r.id);
    const nCriar = criar.reduce((a, c) => a + c.qtd, 0);
    await this.prisma.$transaction(async (tx) => {
      if (prender.length && exp.pedidoId) {
        await tx.unidadeEstoque.updateMany({ where: { id: { in: prender }, pedidoId: null, status: 'reservado', expedicaoId: null }, data: { pedidoId: exp.pedidoId } });
      }
      if (!nCriar) return;
      const ymd = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const ultimo = await tx.unidadeEstoque.findFirst({ where: { codigo: { startsWith: `UN-${ymd}-` } }, orderBy: { codigo: 'desc' }, select: { codigo: true } });
      let seq = ultimo ? Number(ultimo.codigo.slice(-6)) || 0 : 0;
      const linhas: Prisma.UnidadeEstoqueCreateManyInput[] = [];
      for (const c of criar) {
        const p = c.alvo.produtoId != null ? pMap.get(c.alvo.produtoId) : undefined;
        for (let k = 0; k < c.qtd; k++) {
          const codigo = `UN-${ymd}-${String(++seq).padStart(6, '0')}`;
          novas.push({ codigo, alvo: c.alvo });
          linhas.push({
            empresaId, codigo, tipo: 'produto', produtoId: c.alvo.produtoId, descricao: p?.descricao ?? c.alvo.descricao,
            cor: c.alvo.cor, tamanho: c.alvo.tamanho || null, origem: 'expedicao', status: 'reservado',
            pedidoId: exp.pedidoId, loteEntrada: `ETQ-${exp.numero}`, criadoPor: usuario,
          });
        }
      }
      await tx.unidadeEstoque.createMany({ data: linhas });
    }, { maxWait: 15_000, timeout: 30_000 });

    // Etiquetas: reimpressas + novas, agrupadas por produto e tamanho.
    const codCli = (produtoId: number | null, tam: string) => {
      const m = produtoId != null ? (pMap.get(produtoId)?.codigosPorTamanho as Record<string, string> | null) : null;
      return m && typeof m === 'object' ? String(m[tam.toUpperCase()] ?? m[tam] ?? '').trim() : '';
    };
    const todas = [...reimprimir.map((r) => ({ codigo: r.codigo, alvo: r.alvo })), ...novas];
    const ordemTam = (t: string) => ['PP', 'P', 'M', 'G', 'GG', 'XG', 'EG', 'G1', 'G2', 'G3', 'G4', 'G5'].indexOf(t);
    todas.sort((a, b) => a.alvo.descricao.localeCompare(b.alvo.descricao) || ordemTam(a.alvo.tamanho) - ordemTam(b.alvo.tamanho) || a.codigo.localeCompare(b.codigo));
    const pecas = [];
    for (const t of todas) {
      const bc = await bwipjs.toBuffer({ bcid: 'code128', text: t.codigo, scale: 2, height: 12, includetext: false, padding: 0 });
      pecas.push({
        produto: (t.alvo.produtoId != null ? pMap.get(t.alvo.produtoId)?.codigo : null) ?? '—',
        codCliente: codCli(t.alvo.produtoId, t.alvo.tamanho), descricao: t.alvo.descricao, tamanho: t.alvo.tamanho || '—',
        codigo: t.codigo, barcode: 'data:image/png;base64,' + bc.toString('base64'),
      });
    }
    const cliente = await this.prisma.cliente.findUnique({ where: { id: exp.clienteId } });
    return {
      empresa: pedido?.filial ? { nome: pedido.filial.nome } : { nome: 'GRUPO CHERKESIAN' },
      numero: exp.numero, nf: exp.nf, pedido: pedido?.numero ?? '—',
      destino: cliente?.nome ?? '—', total: pecas.length, pecas,
      resumo: {
        esperadas: conf.esperadas, jaBipadas: conf.conferidas, faltam: totalFalta,
        reimpressas: reimprimir.length, novas: novas.length,
        porTamanho: alvos.map((a) => ({ descricao: a.descricao, tamanho: a.tamanho || '—', faltam: a.falta })),
      },
    };
  }

  /**
   * Expedição AVULSA: saída sem pedido de venda e sem nota fiscal — amostra, peça
   * piloto, reposição, envio para facção, transferência. Segue o mesmo caminho das
   * outras (conferência por bipagem, canal de envio no despacho, romaneio), só que
   * sem faturar e sem abater pedido nenhum.
   *
   * O MOTIVO é obrigatório: é ele que explica depois por que a mercadoria saiu sem
   * nota. Sem isso, saída avulsa vira buraco no estoque que ninguém sabe justificar.
   */
  async criarAvulsa(dto: CreateExpedicaoAvulsaDto, empresaId: number, usuario?: string) {
    const cliente = await this.prisma.cliente.findFirst({ where: { id: dto.clienteId, empresaId } });
    if (!cliente) throw new NotFoundException(`Cliente ${dto.clienteId} não encontrado.`);

    let uni: { nome: string; logradouro: string | null; numeroEndereco: string | null; municipio: string | null; uf: string | null; cep: string | null } | null = null;
    if (dto.clienteUnidadeId) {
      uni = await this.prisma.clienteUnidade.findFirst({
        where: { id: dto.clienteUnidadeId, clienteId: cliente.id },
        select: { nome: true, logradouro: true, numeroEndereco: true, municipio: true, uf: true, cep: true },
      });
      if (!uni) throw new NotFoundException('Unidade do cliente não encontrada.');
    }

    // Produtos do catálogo: puxa descrição e cor de quem não informou.
    const pIds = [...new Set(dto.itens.map((i) => i.produtoId).filter((x): x is number => x != null))];
    const prods = pIds.length
      ? await this.prisma.produto.findMany({ where: { id: { in: pIds }, empresaId }, select: { id: true, codigo: true, descricao: true, cor: true } })
      : [];
    const pMap = new Map(prods.map((p) => [p.id, p]));
    for (const id of pIds) if (!pMap.has(id)) throw new NotFoundException(`Produto ${id} não encontrado.`);

    const somaGrade = (g?: Record<string, number>) =>
      Object.values(g ?? {}).reduce((s, v) => s + (Number(v) || 0), 0);

    const itens = dto.itens.map((i) => {
      const p = i.produtoId != null ? pMap.get(i.produtoId) : undefined;
      const grade = i.grade && Object.keys(i.grade).length
        ? Object.fromEntries(Object.entries(i.grade).map(([t, q]) => [t.toUpperCase(), Number(q) || 0]).filter(([, q]) => (q as number) > 0))
        : null;
      const qtd = grade ? somaGrade(grade as Record<string, number>) : Math.floor(Number(i.quantidade) || 0);
      const descricao = (i.descricao ?? p?.descricao ?? '').trim();
      if (!descricao) throw new BadRequestException('Cada item precisa de um produto do catálogo ou de uma descrição.');
      if (!(qtd > 0)) throw new BadRequestException(`Quantidade inválida no item "${descricao}".`);
      return {
        produtoId: i.produtoId ?? null,
        descricao,
        cor: (i.cor ?? p?.cor ?? null) || null,
        quantidade: qtd,
        grade,
        valorUnit: Number(i.valorUnit ?? 0),
      };
    });
    const pecas = itens.reduce((s, i) => s + i.quantidade, 0);

    const end = dto.endereco ?? (uni ? [uni.logradouro, uni.numeroEndereco].filter(Boolean).join(', ') : [cliente.logradouro, cliente.numeroEndereco].filter(Boolean).join(', '));
    const cidUf = dto.cidadeUf ?? (uni ? `${uni.municipio ?? ''}/${uni.uf ?? ''}` : `${cliente.municipio ?? ''}/${cliente.uf ?? ''}`);

    const exp = await this.prisma.$transaction(async (tx) => {
      const numero = await this.gerarNumero(tx);
      return tx.expedicao.create({
        data: {
          numero,
          pedidoId: null, // avulsa: não abate pedido
          clienteId: cliente.id,
          pecas,
          itens: itens as unknown as Prisma.InputJsonValue,
          endereco: end || null,
          cidadeUf: cidUf.replace(/^\/|\/$/g, '') || null,
          cep: dto.cep ?? uni?.cep ?? cliente.cep ?? null,
          volumes: dto.volumes ?? 1,
          rastreio: this.gerarRastreio(),
          status: 'Separado',
          // Motivo + observação ficam no campo de controle, que já sai no romaneio.
          motivoAvulsa: [dto.motivo, dto.observacao?.trim()].filter(Boolean).join(' · ').slice(0, 500),
        },
      });
    }, { maxWait: 15_000, timeout: 30_000 });

    await this.prisma.notificacao.create({
      data: {
        empresaId, tipo: 'expedicao_avulsa',
        areas: ['expedicao', 'vendas'] as unknown as Prisma.InputJsonValue,
        titulo: `Expedição AVULSA ${exp.numero} — ${dto.motivo}`.slice(0, 200),
        mensagem: `${pecas} peça(s) para ${cliente.nome}, SEM pedido e SEM nota fiscal. Motivo: ${dto.motivo}.${dto.observacao ? ' ' + dto.observacao : ''}`.slice(0, 1000),
        refTipo: 'expedicao', refId: exp.id,
      },
    }).catch(() => undefined);

    return { ...exp, motivo: dto.motivo, itensResumo: itens.length, usuario };
  }

  private async montarDados(
    dto: CreateExpedicaoDto,
    client: Prisma.TransactionClient | PrismaService,
  ): Promise<Prisma.ExpedicaoCreateInput> {
    const numero = await this.gerarNumero(client);
    return {
      numero,
      pedidoId: dto.pedidoId,
      clienteId: dto.clienteId,
      loteId: dto.loteId,
      pecas: dto.pecas,
      endereco: dto.endereco,
      cidadeUf: dto.cidadeUf,
      cep: dto.cep,
      nf: dto.nf,
      transportadora: dto.transportadora,
      volumes: dto.volumes ?? 1,
      rastreio: this.gerarRastreio(),
      status: 'Separado',
    };
  }

  private async clienteIdsDaEmpresa(empresaId: number): Promise<number[]> {
    const clientes = await this.prisma.cliente.findMany({
      where: { empresaId },
      select: { id: true },
    });
    return clientes.map((c) => c.id);
  }

  private async gerarNumero(client: Prisma.TransactionClient | PrismaService): Promise<string> {
    const existentes = await client.expedicao.findMany({ select: { numero: true } });
    return proximoSequencial('EXP', existentes.map((e) => e.numero), { pad: 4, separador: '-' });
  }

  /** Rastreio simples baseado no tempo (placeholder até integração com transportadora). */
  private gerarRastreio(): string {
    return `BR${Date.now().toString(36).toUpperCase()}CK`;
  }
}
