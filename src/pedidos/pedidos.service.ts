import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Produto } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreatePedidoDto } from './dto/create-pedido.dto';
import { gradeMista, precoDoTamanho, subtotalDaGrade } from '../common/utils/preco-faixa.util';
import { CreditoService } from '../credito/credito.service';
import { proximoSequencial } from '../common/utils/codigo.util';
import { NotificacoesService } from '../notificacoes/notificacoes.service';
import { ArquivosService } from '../arquivos/arquivos.service';
import { EstoqueService } from '../estoque/estoque.service';
import { AuthUser } from '../auth/auth.types';
import { ehVendedor, escopoCarteira, negarAoVendedor, pedidoEhDaCarteira, PedidoParaCarteira } from '../common/rbac/carteira';
import { avisoCancelamento, opCancelavel } from '../ops/op-status';
import {
  ItemDoPedido,
  ProdutoSemHistorico,
  etapaAoAprovar,
  motivoPiloto,
  produtosQueExigemPiloto,
} from './produto-novo';

@Injectable()
export class PedidosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly credito: CreditoService,
    private readonly notificacoes: NotificacoesService,
    private readonly arquivos: ArquivosService,
    private readonly estoque: EstoqueService,
  ) {}

  async findAll(empresaId: number, scope?: { vendedorId: number; usuario: string; user?: AuthUser }) {
    /**
     * Escopo do vendedor. Olhar só `vendedorId` não bastava: nos dados reais esse
     * campo está vazio e a carteira vive em `Cliente.representante` /
     * `Contrato.vendedor` / `Pedido.comissaoRepresentante`. Por isso o vendedor
     * via ZERO pedidos aqui enquanto via a empresa inteira no dashboard.
     */
    let where: Prisma.PedidoWhereInput = { empresaId };
    if (scope) {
      const alt: Prisma.PedidoWhereInput[] = [{ vendedorId: scope.vendedorId }, { criadoPor: scope.usuario }];
      if (scope.user) {
        const esc = await escopoCarteira(this.prisma, scope.user);
        if (esc.limitado) alt.push({ clienteId: { in: esc.clienteIds } });
      }
      where = { empresaId, OR: alt };
    }
    const pedidos = await this.prisma.pedido.findMany({
      where,
      omit: { ocArquivo: true }, // não trafega o base64 da OC na listagem
      include: {
        itens: true,
        cliente: { select: { id: true, nome: true, fantasia: true } },
        filial: { select: { id: true, nome: true, matriz: true } },
        ops: { select: { numero: true, status: true } },
      },
      orderBy: { id: 'desc' },
    });

    // NF-e vinculadas ao pedido (nº + status + tipo) para exibir na lista.
    const notas = await this.prisma.notaFiscal.findMany({
      where: { empresaId, pedidoId: { not: null } },
      select: { pedidoId: true, numero: true, status: true, tipo: true },
      orderBy: { id: 'asc' },
    });
    const nfPorPedido = new Map<number, { numero: string; status: string; tipo: string }[]>();
    for (const n of notas) {
      const arr = nfPorPedido.get(n.pedidoId as number) ?? [];
      arr.push({ numero: n.numero, status: n.status, tipo: n.tipo });
      nfPorPedido.set(n.pedidoId as number, arr);
    }

    // Ordens de compra geradas pela automação (referência ao pedido no motivo).
    // OC CANCELADA não aparece no pedido: aparecia em vermelho como se a compra
    // ainda estivesse pendente (PV284: OC-0102..0105, reposição automática que
    // foi cancelada). Recebida aparece, marcada como recebida.
    const ocs = await this.prisma.ordemCompra.findMany({
      where: { fornecedor: { empresaId }, status: { not: 'cancelada' } },
      select: { numero: true, motivo: true, status: true },
    });

    // Unidade/filial do cliente (destinatário) para exibir na lista, ao lado do cliente.
    const uniIds = [...new Set(pedidos.map((p) => p.clienteUnidadeId).filter((x): x is number => x != null))];
    const unidades = uniIds.length
      ? await this.prisma.clienteUnidade.findMany({ where: { id: { in: uniIds } }, select: { id: true, nome: true, cnpjCpf: true } })
      : [];
    const uniMap = new Map(unidades.map((u) => [u.id, u]));

    // Desmembramento: nº do pai (p/ o filho) e lista de parciais (filhos) de cada pai.
    const numById = new Map(pedidos.map((p) => [p.id, p.numero]));
    const filhosPorPai = new Map<number, { numero: string; status: string; valorTotal: Prisma.Decimal }[]>();
    for (const p of pedidos) {
      if (p.pedidoPaiId != null) {
        const arr = filhosPorPai.get(p.pedidoPaiId) ?? [];
        arr.push({ numero: p.numero, status: p.status, valorTotal: p.valorTotal });
        filhosPorPai.set(p.pedidoPaiId, arr);
      }
    }

    return pedidos.map((p) => {
      const uni = p.clienteUnidadeId != null ? uniMap.get(p.clienteUnidadeId) : null;
      return {
        ...p,
        unidadeNome: uni?.nome ?? null,
        unidadeCnpj: uni?.cnpjCpf ?? null,
        nfs: nfPorPedido.get(p.id) ?? [],
        opsNumeros: p.ops.map((o) => o.numero),
        ocsNumeros: ocs.filter((o) => (o.motivo ?? '').includes(p.numero)).map((o) => o.numero),
        ocsRecebidas: ocs.filter((o) => o.status === 'recebida' && (o.motivo ?? '').includes(p.numero)).map((o) => o.numero),
        paiNumero: p.pedidoPaiId != null ? (numById.get(p.pedidoPaiId) ?? null) : null,
        filhos: filhosPorPai.get(p.id) ?? [],
      };
    });
  }

  /**
   * TRAVA DE CARTEIRA por pedido. `user` presente e perfil `vendedor` => o
   * pedido tem que ser dele (mesmo critério da lista). Fora da carteira o erro
   * é o MESMO "não encontrado" de um id que não existe: não confirma ao
   * vendedor que o pedido do colega está lá.
   */
  private async exigirCarteira(id: number, pedido: PedidoParaCarteira, user?: AuthUser): Promise<void> {
    if (!user || !ehVendedor(user)) return;
    if (!(await pedidoEhDaCarteira(this.prisma, user, pedido))) {
      throw new NotFoundException(`Pedido ${id} não encontrado.`);
    }
  }

  async findOne(id: number, empresaId: number, user?: AuthUser) {
    const pedido = await this.prisma.pedido.findUnique({
      where: { id },
      include: {
        itens: true,
        cliente: { select: { id: true, nome: true, fantasia: true } },
        pilotos: true,
        ops: true,
      },
    });
    if (!pedido || pedido.empresaId !== empresaId) {
      throw new NotFoundException(`Pedido ${id} não encontrado.`);
    }
    await this.exigirCarteira(id, pedido, user);
    // `ocArquivo` sai cru (data URI ou `arq:…`), porque o formulário devolve
    // esse mesmo valor no save; o link de exibição vai à parte.
    return { ...pedido, ocArquivoUrl: this.arquivos.url(pedido.ocArquivo) };
  }

  /**
   * Desmembramento: pedidos-filhos parciais deste pedido + o RESIDUAL (o que ainda
   * falta expedir do pedido original, por conta dos envios parciais).
   */
  async parciais(id: number, empresaId: number, user?: AuthUser) {
    const pai = await this.findOne(id, empresaId, user); // já com a trava de carteira · inclui itens (com quantidadeExpedida/gradeExpedida)
    const filhosRaw = await this.prisma.pedido.findMany({
      where: { pedidoPaiId: id, empresaId },
      select: { id: true, numero: true, status: true, etapa: true, valorTotal: true, criadoEm: true, itens: { select: { descricao: true, cor: true, quantidade: true, grade: true } } },
      orderBy: { id: 'asc' },
    });
    const filhos = filhosRaw.map((f) => ({
      id: f.id, numero: f.numero, status: f.status, etapa: f.etapa, valorTotal: Number(f.valorTotal), criadoEm: f.criadoEm,
      pecas: f.itens.reduce((s, i) => s + i.quantidade, 0),
      itens: f.itens.map((i) => ({ descricao: i.descricao, cor: i.cor, quantidade: i.quantidade, grade: i.grade })),
    }));
    const residual = pai.itens.map((it) => {
      const g = (it.grade as Record<string, number> | null) ?? {};
      const ge = (it.gradeExpedida as Record<string, number> | null) ?? {};
      const faltaGrade: Record<string, number> = {};
      for (const [t, q] of Object.entries(g)) { const f = Number(q) - Number(ge[t] ?? 0); if (f > 0) faltaGrade[t] = f; }
      const falta = Math.max(0, it.quantidade - (it.quantidadeExpedida ?? 0));
      return { descricao: it.descricao, cor: it.cor, quantidade: it.quantidade, expedida: it.quantidadeExpedida ?? 0, falta, grade: g, faltaGrade };
    }).filter((r) => r.falta > 0);
    return {
      pedido: { id: pai.id, numero: pai.numero, status: pai.status, etapa: pai.etapa, cliente: (pai as { cliente?: { nome?: string } }).cliente?.nome ?? null },
      filhos,
      residual,
      totalFalta: residual.reduce((s, r) => s + r.falta, 0),
    };
  }

  /** Cria orçamento/pedido. Cliente novo ⇒ exigePiloto (trava a produção depois). */
  /** Valor a gravar em instrucoesEntrega: objeto → grava; {}/null → limpa (JsonNull); ausente → não mexe. */
  private entregaData(dto: CreatePedidoDto): Prisma.InputJsonValue | typeof Prisma.JsonNull | undefined {
    if (dto.instrucoesEntrega === undefined) return undefined;
    const obj = dto.instrucoesEntrega;
    if (!obj || (typeof obj === 'object' && Object.keys(obj).length === 0)) return Prisma.JsonNull;
    return obj as Prisma.InputJsonValue;
  }

  async create(dto: CreatePedidoDto, empresaId: number, criadoPor: string, vendedorId?: number, user?: AuthUser) {
    const cliente = await this.prisma.cliente.findUnique({ where: { id: dto.clienteId } });
    if (!cliente || cliente.empresaId !== empresaId) {
      throw new NotFoundException(`Cliente ${dto.clienteId} não encontrado.`);
    }
    if (user && ehVendedor(user)) {
      // Vendedor só registra venda/orçamento com COMPROVANTE do pedido do cliente:
      // a ordem de compra ou o print da conversa. É a dupla checagem da diretoria —
      // sem isso não há como conferir depois o que o cliente de fato pediu.
      if (!String(dto.ocArquivo ?? '').trim()) {
        throw new BadRequestException(
          'Anexe a ordem de compra do cliente ou o print da conversa em que ele solicitou. É obrigatório para registrar a venda.',
        );
      }
      // E o cliente tem que ser da carteira dele.
      const esc = await escopoCarteira(this.prisma, user);
      if (!esc.clienteIds.includes(dto.clienteId)) {
        throw new NotFoundException(`Cliente ${dto.clienteId} não encontrado.`);
      }
      // Comissão NÃO é escolha de quem vende: representante, % e base vêm do
      // cadastro do cliente (que só a administração altera). O que o formulário
      // mandar é descartado — era por aqui que o vendedor definia a própria comissão.
      dto.comissaoRepresentante = (cliente.representante ?? '').trim() || user.nome;
      dto.comissaoPercent = cliente.comissaoPercent != null ? Number(cliente.comissaoPercent) : undefined;
      dto.comissaoComImposto = cliente.comissaoComImposto ?? undefined;
    }

    // Crédito: consulta na criação do pedido. Restrição bloqueia; À VISTA pode avançar
    // com a confirmação do colaborador; a prazo exige liberação do admin.
    const credito = await this.credito.avaliarParaPedido(dto.clienteId, empresaId, criadoPor, {
      formaPagamento: dto.formaPagamento,
      aVistaConfirmado: dto.creditoAVistaConfirmado,
    });
    if (!credito.permitido) throw new ConflictException(credito.motivo);

    // Resolve itens (valida produto, herda descrição) e soma o total.
    let valorTotal = new Prisma.Decimal(0);
    const itensData: Prisma.PedidoItemCreateWithoutPedidoInput[] = [];
    for (const item of dto.itens) {
      let descricao = item.descricao;
      let produto: Produto | null = null;
      if (item.produtoId) {
        produto = await this.prisma.produto.findUnique({ where: { id: item.produtoId } });
        if (!produto || produto.empresaId !== empresaId) {
          throw new NotFoundException(`Produto ${item.produtoId} não encontrado.`);
        }
        descricao = descricao ?? produto.descricao;
      }
      if (!descricao) {
        throw new BadRequestException('Cada item precisa de descrição ou de um produtoId válido.');
      }
      const valorUnit = new Prisma.Decimal(item.valorUnit);
      const { grade, quantidade } = this.normalizarGrade(item);
      valorTotal = valorTotal.plus(this.subtotalItem(produto, valorUnit, grade, quantidade));
      itensData.push({
        produtoId: item.produtoId,
        descricao,
        cor: item.cor?.trim() || null,
        produtoCorId: item.produtoCorId ?? null,
        quantidade,
        valorUnit,
        grade,
      });
    }

    const numero = await this.gerarNumeroPedido(empresaId);
    const filialId = await this.resolverFilial(empresaId, dto.filialId);

    // Anexo da OC vai para o bucket antes de gravar (fora de transação: é rede).
    if (dto.ocArquivo) dto.ocArquivo = await this.arquivos.guardar(dto.ocArquivo, 'ordens-compra');
    const pedido = await this.prisma.pedido.create({
      data: {
        empresaId,
        numero,
        clienteId: dto.clienteId,
        clienteUnidadeId: dto.clienteUnidadeId ?? null,
        filialId,
        valorTotal,
        bonificacao: dto.bonificacao ?? false,
        status: 'Orçamento',
        etapa: 'orcamento',
        clienteNovo: cliente.clienteNovo,
        prazoEntrega: dto.prazoEntrega ? new Date(dto.prazoEntrega) : undefined,
        formaPagamento: dto.formaPagamento,
        frete: dto.frete,
        valorFrete: dto.valorFrete ?? 0,
        ordemCompraCliente: dto.ordemCompraCliente,
        obs: dto.obs,
        obsComercial: dto.obsComercial,
        comissaoRepresentante: dto.comissaoRepresentante,
        comissaoPercent: dto.comissaoPercent ?? undefined,
        comissaoComImposto: dto.comissaoComImposto ?? undefined,
        ocArquivo: dto.ocArquivo === null ? null : (dto.ocArquivo ?? undefined),
        ocArquivoNome: dto.ocArquivoNome === null ? null : (dto.ocArquivoNome ?? undefined),
        instrucoesEntrega: this.entregaData(dto),
        criadoPor,
        vendedorId: vendedorId ?? null,
        itens: { create: itensData },
      },
      include: { itens: true },
    });

    // A notificação de "pedido novo" NÃO sai aqui: todo pedido nasce como ORÇAMENTO.
    // Ela é disparada só quando o orçamento é APROVADO (vira pedido) — ver aprovar().
    // `exigePiloto` avisa a tela já na criação: quem vende precisa saber que a
    // peça vai passar por amostra ANTES de prometer prazo ao cliente.
    const novos = await this.produtosSemHistorico(pedido.itens);
    return { ...pedido, exigePiloto: novos.length > 0, produtosNovos: novos.map((p) => p.descricao) };
  }

  /**
   * Edita/RETIFICA um pedido. Em orçamento/aprovado/piloto substitui os itens.
   * Se o pedido JÁ tem produção/expedição, faz uma retificação SEGURA: preserva o
   * que já foi expedido (não reduz abaixo do enviado nem remove item já expedido).
   * Nunca edita com NF ativa — cancele a NF antes.
   */
  async update(id: number, dto: CreatePedidoDto, empresaId: number, user?: AuthUser) {
    const pedido = await this.prisma.pedido.findUnique({ where: { id }, include: { ops: true, itens: true } });
    if (!pedido || pedido.empresaId !== empresaId) throw new NotFoundException(`Pedido ${id} não encontrado.`);
    const vendedor = !!user && ehVendedor(user);
    await this.exigirCarteira(id, pedido, user);
    // Trocar o cliente do pedido também passa pela carteira: senão o vendedor
    // "empurra" um pedido dele para um cliente do colega.
    if (vendedor && dto.clienteId !== pedido.clienteId) {
      const esc = await escopoCarteira(this.prisma, user as AuthUser);
      if (!esc.clienteIds.includes(dto.clienteId)) throw new NotFoundException(`Cliente ${dto.clienteId} não encontrado.`);
    }
    const nfAtiva = await this.prisma.notaFiscal.findFirst({ where: { pedidoId: id, status: { in: ['autorizada', 'pendente'] } } });
    if (nfAtiva) throw new ConflictException(`Não é possível retificar: existe a nota fiscal ${nfAtiva.numero} ATIVA. Cancele a NF antes de editar.`);

    const cliente = await this.prisma.cliente.findUnique({ where: { id: dto.clienteId } });
    if (!cliente || cliente.empresaId !== empresaId) throw new NotFoundException(`Cliente ${dto.clienteId} não encontrado.`);

    // Recalcula itens e total (mesma validação da criação).
    let valorTotal = new Prisma.Decimal(0);
    const novos: Array<{ produtoId: number | null; descricao: string; cor: string | null; produtoCorId: number | null; quantidade: number; valorUnit: Prisma.Decimal; grade: Prisma.InputJsonValue | null }> = [];
    for (const item of dto.itens) {
      let descricao = item.descricao;
      let produto: Produto | null = null;
      if (item.produtoId) {
        produto = await this.prisma.produto.findUnique({ where: { id: item.produtoId } });
        if (!produto || produto.empresaId !== empresaId) throw new NotFoundException(`Produto ${item.produtoId} não encontrado.`);
        descricao = descricao ?? produto.descricao;
      }
      if (!descricao) throw new BadRequestException('Cada item precisa de descrição ou de um produtoId válido.');
      const valorUnit = new Prisma.Decimal(item.valorUnit);
      const { grade, quantidade } = this.normalizarGrade(item);
      valorTotal = valorTotal.plus(this.subtotalItem(produto, valorUnit, grade, quantidade));
      novos.push({ produtoId: item.produtoId ?? null, descricao, cor: item.cor?.trim() || null, produtoCorId: item.produtoCorId ?? null, quantidade, valorUnit, grade: (grade ?? null) as Prisma.InputJsonValue | null });
    }

    const filialId = await this.resolverFilial(empresaId, dto.filialId);
    const dadosPedido = {
      clienteId: dto.clienteId,
      clienteUnidadeId: dto.clienteUnidadeId ?? null,
      filialId,
      valorTotal,
      bonificacao: dto.bonificacao ?? false,
      clienteNovo: cliente.clienteNovo,
      prazoEntrega: dto.prazoEntrega ? new Date(dto.prazoEntrega) : null,
      formaPagamento: dto.formaPagamento,
      frete: dto.frete,
      valorFrete: dto.valorFrete,
      ordemCompraCliente: dto.ordemCompraCliente,
      obs: dto.obs,
      obsComercial: dto.obsComercial,
      // Vendedor não altera comissão: representante e % ficam como estão no pedido.
      comissaoRepresentante: vendedor ? undefined : dto.comissaoRepresentante,
      comissaoPercent: vendedor ? undefined : (dto.comissaoPercent ?? undefined),
      instrucoesEntrega: this.entregaData(dto),
    };

    const temExpedido = pedido.itens.some((i) => (i.quantidadeExpedida ?? 0) > 0);
    const emProducao = pedido.ops.length > 0 || ['material', 'compra', 'producao', 'estoque', 'expedicao', 'parcial', 'concluido'].includes(pedido.etapa);

    // Caminho simples: sem produção/expedição → substitui os itens (orçamento/aprovado/piloto).
    if (!temExpedido && !emProducao) {
      return this.prisma.$transaction(async (tx) => {
        await tx.pedidoItem.deleteMany({ where: { pedidoId: id } });
        return tx.pedido.update({ where: { id }, data: { ...dadosPedido, itens: { create: novos.map((n) => ({ produtoId: n.produtoId ?? undefined, descricao: n.descricao, cor: n.cor, quantidade: n.quantidade, valorUnit: n.valorUnit, grade: n.grade ?? Prisma.JsonNull })) } }, include: { itens: true } });
      }, { maxWait: 15_000, timeout: 30_000 });
    }

    // ===== RETIFICAÇÃO SEGURA (pedido já em produção/expedido) =====
    // Chave inclui o PREÇO: um mesmo produto+cor pode ter DUAS linhas (preço base
    // dos tamanhos normais e preço especial dos tamanhos grandes) — sem o preço na
    // chave as duas colidiriam e uma linha (ex.: os tamanhos P) seria perdida.
    const norm = (s?: string | null) => String(s ?? '').trim().toUpperCase();
    const preco = (v: Prisma.Decimal) => Number(v).toFixed(2);
    const chave = (produtoId: number | null, cor: string | null, valorUnit: Prisma.Decimal) => `${produtoId ?? 0}|${norm(cor)}|${preco(valorUnit)}`;
    // Pode haver VÁRIAS linhas com a MESMA chave (grade normal + grade especial do mesmo
    // produto/cor quando precoEspecial == precoBase). Guardamos uma LISTA por chave e casamos
    // 1:1 — senão a 2ª linha sobrescreve a 1ª e uma grade some (bug do PV71: sumiu a grade
    // normal e sobrou só a especial).
    const porChave = new Map<string, typeof pedido.itens>();
    for (const i of pedido.itens) { const k = chave(i.produtoId, i.cor, i.valorUnit); const a = porChave.get(k) ?? []; a.push(i); porChave.set(k, a); }
    const usados = new Set<number>();
    return this.prisma.$transaction(async (tx) => {
      for (const nv of novos) {
        const lista = porChave.get(chave(nv.produtoId, nv.cor, nv.valorUnit));
        const ex = lista && lista.length ? lista.shift() : undefined;
        if (ex) {
          usados.add(ex.id);
          const jaExp = ex.quantidadeExpedida ?? 0;
          if (nv.quantidade < jaExp) throw new ConflictException(`"${nv.descricao}": não pode reduzir para ${nv.quantidade} — já foram expedidas ${jaExp} peça(s).`);
          const gExp = (ex.gradeExpedida as Record<string, number> | null) ?? {};
          if (nv.grade && typeof nv.grade === 'object') {
            for (const [t, q] of Object.entries(gExp)) {
              if (Number((nv.grade as Record<string, number>)[t] ?? 0) < Number(q)) throw new ConflictException(`"${nv.descricao}" TAM ${t}: não pode ficar abaixo do já expedido (${q}).`);
            }
          }
          await tx.pedidoItem.update({ where: { id: ex.id }, data: { descricao: nv.descricao, valorUnit: nv.valorUnit, quantidade: nv.quantidade, grade: nv.grade ?? Prisma.JsonNull } });
        } else {
          await tx.pedidoItem.create({ data: { pedidoId: id, produtoId: nv.produtoId ?? undefined, descricao: nv.descricao, cor: nv.cor, quantidade: nv.quantidade, valorUnit: nv.valorUnit, grade: nv.grade ?? Prisma.JsonNull } });
        }
      }
      // Remoções: só itens que NÃO foram expedidos.
      for (const ex of pedido.itens) {
        if (usados.has(ex.id)) continue;
        if ((ex.quantidadeExpedida ?? 0) > 0) throw new ConflictException(`Não é possível remover "${ex.descricao}" — já tem ${ex.quantidadeExpedida} peça(s) expedida(s).`);
        await tx.pedidoItem.delete({ where: { id: ex.id } });
      }
      // ===== SINCRONIZA as OPs com o pedido retificado (evita erro de produção) =====
      const { opsSincronizadas, opsAviso } = await this.sincronizarOps(tx, pedido.ops, novos, norm);

      // Reavalia a etapa pela expedição real dos itens finais.
      const finais = await tx.pedidoItem.findMany({ where: { pedidoId: id } });
      const tot = finais.reduce((s, i) => s + i.quantidade, 0);
      const exp = finais.reduce((s, i) => s + (i.quantidadeExpedida ?? 0), 0);
      const etapaNova = exp <= 0 ? pedido.etapa : exp >= tot ? 'concluido' : 'parcial';
      const statusNovo = exp <= 0 ? pedido.status : exp >= tot ? 'Concluído' : 'Expedição parcial';
      const atualizado = await tx.pedido.update({ where: { id }, data: { ...dadosPedido, etapa: etapaNova, status: statusNovo }, include: { itens: true } });
      return { ...atualizado, opsSincronizadas, opsAviso };
    }, { maxWait: 15_000, timeout: 30_000 });
  }

  /** Exclui um pedido que ainda não gerou OP nem NF. */
  async remove(id: number, empresaId: number, user?: AuthUser) {
    // Vendedor não exclui pedido — nem o da carteira dele (decisão de 08/12/2026).
    // Excluir apaga itens, pilotos e títulos a receber; ele cancela, e quem apaga
    // é o comercial ou a administração.
    negarAoVendedor(user, 'excluir pedido (use "Cancelar pedido")');
    const pedido = await this.prisma.pedido.findUnique({ where: { id }, include: { ops: true } });
    if (!pedido || pedido.empresaId !== empresaId) throw new NotFoundException(`Pedido ${id} não encontrado.`);
    // O que trava a exclusão é PRODUÇÃO FEITA, não a existência de uma OP. OP em
    // `aguardando_material`/`a_iniciar`, a 0% e sem nada cortado, é só reserva de
    // fila: não baixou material nem virou peça. Ela sai junto com o pedido — senão
    // um pedido cancelado fica preso para sempre por causa de uma OP que nunca
    // começou, e a fila da fábrica acumula lixo.
    const iniciadas = pedido.ops.filter(
      (o) => !['aguardando_material', 'a_iniciar'].includes(o.status) || o.progresso > 0 || o.gradeCortada != null,
    );
    if (iniciadas.length > 0) {
      throw new ConflictException(
        `Pedido ${pedido.numero} já tem produção iniciada (${iniciadas.map((o) => `${o.numero} · ${o.status}`).join(', ')}) — não pode ser excluído. Cancele a produção antes.`,
      );
    }
    const nf = await this.prisma.notaFiscal.findFirst({ where: { pedidoId: id, status: { in: ['autorizada', 'pendente'] } } });
    if (nf) throw new ConflictException(`Pedido vinculado à nota fiscal ativa ${nf.numero} — cancele a NF antes de excluir.`);
    const exp = await this.prisma.expedicao.findFirst({ where: { pedidoId: id }, select: { numero: true } });
    if (exp) throw new ConflictException(`Pedido vinculado à expedição ${exp.numero} — não pode ser excluído.`);
    // Ordens de compra abertas geradas por este pedido: NÃO são apagadas (é compromisso
    // com fornecedor, pode já ter sido pedido). Ficam avisadas no retorno para alguém
    // decidir cancelar.
    const ocsAbertas = await this.prisma.ordemCompra.findMany({
      where: { status: 'aguardando', motivo: { contains: pedido.numero } },
      select: { numero: true, descricao: true },
    });

    await this.prisma.$transaction(async (tx) => {
      // Pilotos (amostras) vinculados são removidos junto; NFs inativas (simulada/
      // rejeitada/cancelada) são desvinculadas p/ manter o histórico sem travar.
      await tx.piloto.deleteMany({ where: { pedidoId: id } });
      await tx.oP.deleteMany({ where: { pedidoId: id } }); // só as que nunca começaram (checado acima)
      await tx.notaFiscal.updateMany({ where: { pedidoId: id }, data: { pedidoId: null } });
      await tx.contaReceber.deleteMany({ where: { pedidoId: id } });
      await tx.pedidoItem.deleteMany({ where: { pedidoId: id } });
      await tx.pedido.delete({ where: { id } });
    }, { maxWait: 15_000, timeout: 30_000 });
    return {
      removido: true,
      id,
      numero: pedido.numero,
      opsRemovidas: pedido.ops.map((o) => o.numero),
      ordensCompraAbertas: ocsAbertas.map((o) => o.numero),
      aviso: ocsAbertas.length
        ? `Atenção: ${ocsAbertas.length} ordem(ns) de compra continuam ABERTAS (${ocsAbertas.map((o) => o.numero).join(', ')}) — foram geradas para este pedido. Cancele em Compras se o material não for mais necessário.`
        : undefined,
    };
  }

  /**
   * Sincroniza as OPs com o pedido retificado: ajusta quantidade + grade por tamanho
   * de cada OP ao novo item (produto+cor). NUNCA reduz abaixo do que já foi cortado;
   * flags para casos ambíguos (várias OPs, item removido, OP concluída). Escala o
   * romaneio de materiais proporcional à nova quantidade.
   */
  private async sincronizarOps(
    tx: Prisma.TransactionClient,
    ops: Array<{ id: number; numero: string; produtoId: number | null; cor: string | null; quantidade: number; quantidadeCortada: number | null; gradeCortada: unknown; romaneioMateriais: unknown; status: string }>,
    novos: Array<{ produtoId: number | null; cor: string | null; quantidade: number; grade: Prisma.InputJsonValue | null }>,
    norm: (s?: string | null) => string,
  ): Promise<{ opsSincronizadas: string[]; opsAviso: string[] }> {
    const opsSincronizadas: string[] = [];
    const opsAviso: string[] = [];
    if (!ops.length) return { opsSincronizadas, opsAviso };

    // Agrega os itens novos por produto+cor (base+especial do mesmo produto/cor somam).
    const agg = new Map<string, { qty: number; grade: Record<string, number> }>();
    for (const nv of novos) {
      const k = `${nv.produtoId ?? 0}|${norm(nv.cor)}`;
      const cur = agg.get(k) ?? { qty: 0, grade: {} };
      cur.qty += nv.quantidade;
      if (nv.grade && typeof nv.grade === 'object') for (const [t, q] of Object.entries(nv.grade as Record<string, number>)) cur.grade[norm(t)] = (cur.grade[norm(t)] ?? 0) + Number(q);
      agg.set(k, cur);
    }
    // Agrupa OPs por produto+cor.
    const opsPorChave = new Map<string, typeof ops>();
    for (const op of ops) { const k = `${op.produtoId ?? 0}|${norm(op.cor)}`; const a = opsPorChave.get(k) ?? []; a.push(op); opsPorChave.set(k, a); }

    for (const [k, lista] of opsPorChave) {
      const alvo = agg.get(k);
      if (lista.length > 1) { opsAviso.push(`${lista.map((o) => o.numero).join('/')}: mais de uma OP p/ o mesmo produto/cor — ajuste manual.`); continue; }
      const op = lista[0];
      const cortado = Number(op.quantidadeCortada ?? 0);
      const gradeCort = (op.gradeCortada as Record<string, number> | null) ?? {};
      if (!alvo || alvo.qty <= 0) {
        opsAviso.push(`${op.numero}: item removido/zerado no pedido — revise ou cancele a OP (${op.quantidade} pç).`);
        await tx.oP.update({ where: { id: op.id }, data: { corteObs: '⚠ Item removido/zerado na retificação do pedido. Revise ou cancele esta OP.' } });
        continue;
      }
      if (op.status === 'concluido') { if (alvo.qty !== op.quantidade) opsAviso.push(`${op.numero}: já concluída, mas o pedido mudou p/ ${alvo.qty} pç — revise.`); continue; }
      if (alvo.qty < cortado) { opsAviso.push(`${op.numero}: nova qtd ${alvo.qty} < já cortado ${cortado} — mantive o corte.`); continue; }

      // Grade nova: nunca abaixo do já cortado por tamanho.
      const novaGrade: Record<string, number> | undefined = Object.keys(alvo.grade).length ? { ...alvo.grade } : undefined;
      if (novaGrade) for (const [t, qc] of Object.entries(gradeCort)) { const tn = norm(t); if ((novaGrade[tn] ?? 0) < Number(qc)) novaGrade[tn] = Number(qc); }
      const novaQtd = Math.max(alvo.qty, cortado);

      // Escala o romaneio de materiais proporcional à nova quantidade.
      let romaneio = op.romaneioMateriais as Array<{ quantidade: number; [x: string]: unknown }> | null;
      if (romaneio && Array.isArray(romaneio) && op.quantidade > 0 && novaQtd !== op.quantidade) {
        const ratio = novaQtd / op.quantidade;
        romaneio = romaneio.map((r) => ({ ...r, quantidade: Number((Number(r.quantidade) * ratio).toFixed(4)) }));
      }

      await tx.oP.update({
        where: { id: op.id },
        data: {
          quantidade: novaQtd,
          gradeTamanhos: (novaGrade as Prisma.InputJsonValue) ?? Prisma.JsonNull,
          ...(romaneio ? { romaneioMateriais: romaneio as Prisma.InputJsonValue } : {}),
          corteObs: `Grade/quantidade sincronizada com a retificação do pedido (${new Date().toISOString().slice(0, 10)}).`,
        },
      });
      opsSincronizadas.push(op.numero);
    }
    return { opsSincronizadas, opsAviso };
  }

  /**
   * CANCELA o pedido (mantém o registro, marca etapa=cancelado). Diferente de excluir.
   * Não permite se houver NF ativa (autorizada/pendente) — cancele a NF antes.
   *
   * E CANCELA AS OPs JUNTO. Antes o cancelamento parava no pedido e as ordens de
   * produção ficavam vivas: a fábrica seguia com produção contratada de um pedido
   * que não existia mais, e as OPs continuavam contando na fila do PCP e no radar
   * de atraso. O PV139 estava assim — cancelado, com 5 OPs e 62 peças em pé.
   *
   * O que NÃO é mexido, de propósito:
   *  · OP já concluída — a peça existe; cancelar o papel não desfaz o que foi feito.
   *  · Saldo de material — pode já ter sido cortado. Devolver no automático criaria
   *    estoque que não existe na prateleira. O aviso fica na OP para conferência.
   *  · Ordens de compra em aberto — comprar ou não é decisão de compras, não efeito
   *    colateral de um cancelamento.
   */
  async cancelar(id: number, empresaId: number, usuario?: string, user?: AuthUser) {
    const pedido = await this.prisma.pedido.findUnique({ where: { id } });
    if (!pedido || pedido.empresaId !== empresaId) throw new NotFoundException(`Pedido ${id} não encontrado.`);
    await this.exigirCarteira(id, pedido, user); // vendedor cancela só o que é da carteira dele
    if (pedido.etapa === 'cancelado') return { ...pedido, jaCancelado: true };
    const nf = await this.prisma.notaFiscal.findFirst({ where: { pedidoId: id, status: { in: ['autorizada', 'pendente'] } } });
    if (nf) throw new ConflictException(`Pedido vinculado à nota fiscal ativa ${nf.numero} — cancele a NF antes de cancelar o pedido.`);

    const ops = await this.prisma.oP.findMany({ where: { pedidoId: id }, select: { id: true, numero: true, status: true, quantidade: true } });
    const aCancelar = ops.filter((o) => opCancelavel(o.status));
    const jaConcluidas = ops.filter((o) => o.status === 'concluido');

    const atualizado = await this.prisma.$transaction(async (tx) => {
      const ped = await tx.pedido.update({ where: { id }, data: { etapa: 'cancelado', status: 'Cancelado' } });
      // Uma ida ao banco por STATUS de origem (e não por OP): o aviso colado na
      // OP precisa dizer de onde ela veio, e são poucos status distintos.
      const porStatus = new Map<string, number[]>();
      for (const o of aCancelar) {
        const arr = porStatus.get(o.status) ?? [];
        arr.push(o.id);
        porStatus.set(o.status, arr);
      }
      for (const [status, ids] of porStatus) {
        await tx.oP.updateMany({
          where: { id: { in: ids } },
          data: { status: 'cancelado', corteObs: avisoCancelamento(pedido.numero, status) },
        });
      }
      return ped;
    }, PedidosService.TX_PRODUCAO);

    if (aCancelar.length) {
      await this.prisma.log.create({
        data: { usuario: usuario ?? 'sistema', acao: 'Pedido cancelado', entidade: 'Pedido', entidadeId: pedido.numero,
          detalhe: `${aCancelar.length} OP(s) canceladas junto: ${aCancelar.map((o) => `${o.numero} (${o.status}, ${o.quantidade} pç)`).join(', ')}.`
            + (jaConcluidas.length ? ` Mantidas por já estarem concluídas: ${jaConcluidas.map((o) => o.numero).join(', ')}.` : '') },
      }).catch(() => undefined);
    }

    return {
      ...atualizado,
      opsCanceladas: aCancelar.map((o) => o.numero),
      opsMantidas: jaConcluidas.map((o) => o.numero),
    };
  }

  /**
   * Marca/desmarca BONIFICAÇÃO de um pedido sem tocar nos itens — assim NÃO esbarra
   * na trava de retificação (quantidade já expedida). Bonificação = sem conta a
   * receber; a NF sai como remessa de bonificação (CFOP 5910/6910).
   * Trava: se já existe NF ATIVA, precisa cancelar a NF antes (o CFOP muda).
   */
  async definirBonificacao(id: number, empresaId: number, valor: boolean, user?: AuthUser) {
    const pedido = await this.prisma.pedido.findUnique({ where: { id } });
    if (!pedido || pedido.empresaId !== empresaId) throw new NotFoundException(`Pedido ${id} não encontrado.`);
    await this.exigirCarteira(id, pedido, user);
    const nf = await this.prisma.notaFiscal.findFirst({ where: { pedidoId: id, status: { in: ['autorizada', 'pendente'] } } });
    if (nf) throw new ConflictException(`Pedido vinculado à nota fiscal ativa ${nf.numero} — cancele a NF antes de mudar para bonificação (o CFOP da NF muda).`);
    return this.prisma.pedido.update({ where: { id }, data: { bonificacao: valor }, include: { itens: true } });
  }

  /**
   * Pedidos AGUARDANDO MATERIAL de revenda: agrupa as OCs de revenda ainda abertas
   * por pedido (o que compramos de fornecedores e estamos esperando chegar p/ faturar).
   */
  async aguardandoMaterial(empresaId: number, user?: AuthUser) {
    const ocs = await this.prisma.ordemCompra.findMany({
      where: { status: 'aguardando', produtoId: { not: null }, fornecedor: { empresaId } },
      select: { numero: true, descricao: true, quantidade: true, unidade: true, motivo: true, previsao: true, fornecedor: { select: { nome: true } } },
      orderBy: { id: 'asc' },
    });
    const map = new Map<string, Array<{ oc: string; descricao: string; quantidade: number; unidade: string; fornecedor: string; previsao: Date | null }>>();
    for (const o of ocs) {
      const m = /^Pedido (\S+) \(revenda\)$/.exec(o.motivo ?? '');
      const key = m ? m[1] : '(avulsa)';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push({ oc: o.numero, descricao: o.descricao, quantidade: Number(o.quantidade), unidade: o.unidade, fornecedor: o.fornecedor?.nome ?? 'A definir', previsao: o.previsao });
    }
    const numeros = [...map.keys()].filter((k) => k !== '(avulsa)');
    const peds = numeros.length ? await this.prisma.pedido.findMany({ where: { empresaId, numero: { in: numeros } }, select: { id: true, numero: true, status: true, clienteId: true, cliente: { select: { nome: true } } } }) : [];
    const pedMap = new Map(peds.map((p) => [p.numero, p]));
    // Vendedor: só as compras que esperam pedido da carteira dele (as avulsas e
    // as dos outros pedidos são da fábrica/compras, com fornecedor e tudo).
    let visiveis = [...map.entries()];
    if (user && ehVendedor(user)) {
      const esc = await escopoCarteira(this.prisma, user);
      const daCarteira = new Set(peds.filter((p) => esc.clienteIds.includes(p.clienteId)).map((p) => p.numero));
      visiveis = visiveis.filter(([numero]) => daCarteira.has(numero));
    }
    return visiveis.map(([pedido, itens]) => ({
      pedido,
      pedidoId: pedMap.get(pedido)?.id ?? null,
      cliente: pedMap.get(pedido)?.cliente?.nome ?? null,
      status: pedMap.get(pedido)?.status ?? null,
      itens,
    }));
  }

  /**
   * Observações do pedido em QUALQUER etapa. Editar o pedido inteiro depois da OP
   * mexeria em quantidade e preço de coisa que já está na linha; a observação não —
   * e é justamente ela que muda o tempo todo (instrução de entrega, dado que falta
   * na NF, combinado com o cliente).
   */
  async atualizarObs(
    id: number,
    dto: { obs?: string | null; obsComercial?: string | null },
    empresaId: number,
    user?: AuthUser,
  ) {
    const p = await this.prisma.pedido.findFirst({ where: { id, empresaId }, select: { id: true, clienteId: true, vendedorId: true, criadoPor: true } });
    if (!p) throw new NotFoundException(`Pedido ${id} não encontrado.`);
    await this.exigirCarteira(id, p, user);
    const limpa = (v: string | null | undefined) => (v ?? '').trim() || null;
    const data: { obs?: string | null; obsComercial?: string | null } = {};
    if (dto.obs !== undefined) data.obs = limpa(dto.obs);
    if (dto.obsComercial !== undefined) data.obsComercial = limpa(dto.obsComercial);
    return this.prisma.pedido.update({
      where: { id },
      data,
      select: { id: true, numero: true, obs: true, obsComercial: true },
    });
  }

  /**
   * Produtos do pedido que a casa nunca produziu — os que exigem peça-piloto.
   *
   * "Já produzido" = tem OP não cancelada OU piloto liberada. Repare que a
   * pergunta é sobre o PRODUTO, não sobre o cliente: quem compra pela primeira
   * vez uma peça que já sai da fábrica toda semana não precisa de amostra.
   */
  private async produtosSemHistorico(itens: ItemDoPedido[]): Promise<ProdutoSemHistorico[]> {
    const ids = [...new Set(itens.filter((i) => i.produtoId != null && i.quantidade > 0).map((i) => i.produtoId as number))];
    if (!ids.length) return [];
    const [ops, pilotos] = await Promise.all([
      this.prisma.oP.findMany({
        where: { produtoId: { in: ids }, status: { not: 'cancelado' } },
        select: { produtoId: true },
        distinct: ['produtoId'],
      }),
      this.prisma.piloto.findMany({
        where: { produtoId: { in: ids }, liberado: true },
        select: { produtoId: true },
        distinct: ['produtoId'],
      }),
    ]);
    const jaProduzidos = new Set<number>(
      [...ops, ...pilotos].map((x) => x.produtoId).filter((x): x is number => x != null),
    );
    return produtosQueExigemPiloto(itens, jaProduzidos);
  }

  /** Aprova o orçamento: vira pedido e avança a etapa (piloto se há produto novo). */
  async aprovar(id: number, empresaId: number, user?: AuthUser) {
    // Vendedor aprova — mas só orçamento da carteira dele (findOne barra o resto).
    const pedido = await this.findOne(id, empresaId, user);
    if (pedido.etapa !== 'orcamento') {
      throw new ConflictException(
        `Pedido ${pedido.numero} já foi aprovado (etapa atual: ${pedido.etapa}).`,
      );
    }
    const novos = await this.produtosSemHistorico(pedido.itens);
    const proximaEtapa = etapaAoAprovar(novos);
    const atualizado = await this.prisma.pedido.update({
      where: { id },
      data: { etapa: proximaEtapa, status: 'Aprovado' },
      include: { itens: true },
    });
    // Alerta com ciência obrigatória: comercial/PCP/produção só sabem do pedido
    // QUANDO o orçamento é aprovado (vira pedido) — não no orçamento.
    const cli = await this.prisma.cliente.findUnique({ where: { id: atualizado.clienteId }, select: { nome: true } });
    const totalPecas = atualizado.itens.reduce((s, i) => s + i.quantidade, 0);
    await this.notificacoes.criar(empresaId, {
      tipo: 'pedido_novo',
      areas: ['vendas', 'pcp', 'producao'],
      titulo: `Pedido aprovado ${atualizado.numero} — ${cli?.nome ?? ''}`.trim(),
      mensagem: `${totalPecas} peça(s) · valor ${new Prisma.Decimal(atualizado.valorTotal).toFixed(2)}${novos.length ? ` · PRODUTO NOVO, exige peça-piloto: ${novos.map((p) => p.descricao).join(', ')}` : ''}. Providencie a próxima etapa (risco/corte).`,
      refTipo: 'pedido',
      refId: atualizado.id,
    });
    return atualizado;
  }

  /** Alerta (ciência obrigatória) para a produção quando OP(s) são geradas. */
  private async notificarOpsGeradas(
    empresaId: number,
    pedido: { numero: string; cliente?: { nome?: string | null } | null },
    ops: Array<{ id?: number; numero: string; quantidade: number }>,
    situacao: 'liberada' | 'aguardando_material' = 'liberada',
  ): Promise<void> {
    if (!ops?.length) return;
    const totalPecas = ops.reduce((s, o) => s + (Number(o.quantidade) || 0), 0);
    const nums = ops.map((o) => o.numero).join(', ');
    const esperando = situacao === 'aguardando_material';
    await this.notificacoes.criar(empresaId, {
      tipo: 'op_nova',
      areas: esperando ? ['producao', 'pcp', 'compras'] : ['producao', 'pcp'],
      titulo: `${esperando ? 'OP(s) na fila — falta material' : 'Nova(s) OP(s)'} — pedido ${pedido.numero}${pedido.cliente?.nome ? ' · ' + pedido.cliente.nome : ''}`,
      mensagem: esperando
        ? `${ops.length} OP(s) criada(s) AGUARDANDO MATERIAL: ${nums}. Total ${totalPecas} peça(s). NÃO iniciar o corte — liberam quando a compra entrar.`
        : `${ops.length} OP(s) gerada(s): ${nums}. Total ${totalPecas} peça(s). Iniciar risco/corte.`,
      refTipo: 'op',
      refId: ops[0]?.id ?? null,
    });
  }

  /**
   * REVENDA: para os itens de revenda do pedido, confere o estoque do produto e,
   * onde faltar, gera Ordem de Compra (aguardando) para o fornecedor. Retorna as
   * faltas e as OCs criadas. Roda dentro de uma transação (tx).
   */
  private async avaliarRevendaTx(
    tx: Prisma.TransactionClient,
    empresaId: number,
    pedido: { id: number; numero: string; filialId?: number | null },
    itensRevenda: Array<{ produtoId: number | null; descricao: string; quantidade: number; grade?: unknown }>,
  ): Promise<{ faltas: Array<{ produtoId: number; codigo: string; descricao: string; necessario: number; emEstoque: number; falta: number; ocNumero?: string }>; ocs: string[] }> {
    const faltas: Array<{ produtoId: number; codigo: string; descricao: string; necessario: number; emEstoque: number; falta: number; ocNumero?: string }> = [];
    const ocs: string[] = [];
    // Agrega a necessidade (e a grade pedida) por produto de revenda.
    const necPorProd = new Map<number, number>();
    const gradePorProd = new Map<number, Record<string, number>>();
    for (const it of itensRevenda) {
      if (it.produtoId == null) continue;
      necPorProd.set(it.produtoId, (necPorProd.get(it.produtoId) ?? 0) + Number(it.quantidade || 0));
      if (it.grade && typeof it.grade === 'object') {
        const g = gradePorProd.get(it.produtoId) ?? {};
        for (const [t, q] of Object.entries(it.grade as Record<string, number>)) { const n = Number(q) || 0; if (n > 0) g[String(t).toUpperCase()] = (g[String(t).toUpperCase()] ?? 0) + n; }
        gradePorProd.set(it.produtoId, g);
      }
    }
    if (!necPorProd.size) return { faltas, ocs };
    const ids = [...necPorProd.keys()];
    const prods = await tx.produto.findMany({ where: { id: { in: ids } }, select: { id: true, codigo: true, descricao: true, custo: true, fornecedorId: true, unidadeComercial: true, codigoFornecedor: true, descricaoFornecedor: true } });
    const prodMap = new Map(prods.map((p) => [p.id, p]));
    // Estoque disponível por produto (entradas - saídas, somando tamanhos).
    const estoques = await tx.estoque.findMany({ where: { produtoId: { in: ids } }, select: { produtoId: true, entradas: true, saidas: true } });
    const dispPorProd = new Map<number, number>();
    for (const e of estoques) dispPorProd.set(e.produtoId, (dispPorProd.get(e.produtoId) ?? 0) + ((e.entradas ?? 0) - (e.saidas ?? 0)));
    // Código do produto NO FORNECEDOR: pega o mais recente das entradas de NF (se houver).
    const codFornPorProd = new Map<number, string>();
    const entradas = await tx.notaEntradaItem.findMany({ where: { produtoId: { in: ids }, codigoFornecedor: { not: null }, nota: { empresaId } }, orderBy: { id: 'desc' }, select: { produtoId: true, codigoFornecedor: true } });
    for (const e of entradas) { if (e.produtoId != null && !codFornPorProd.has(e.produtoId) && e.codigoFornecedor) codFornPorProd.set(e.produtoId, e.codigoFornecedor); }
    const motivo = `Pedido ${pedido.numero} (revenda)`;
    for (const [produtoId, necessario] of necPorProd) {
      const p = prodMap.get(produtoId);
      if (!p) continue;
      const emEstoque = dispPorProd.get(produtoId) ?? 0;
      const falta = Math.max(0, Math.round(necessario) - Math.round(emEstoque));
      if (falta <= 0) continue;
      // Já existe OC aberta p/ este produto + pedido? Não duplica.
      const jaExiste = await tx.ordemCompra.findFirst({ where: { produtoId, status: 'aguardando', motivo, fornecedor: { empresaId } }, select: { numero: true } });
      let ocNumero = jaExiste?.numero;
      if (!ocNumero) {
        const fornId = p.fornecedorId ?? (await this.fornecedorPlaceholder(tx, empresaId)).id;
        const numero = await this.gerarNumeroOC(tx);
        const custo = p.custo != null ? new Prisma.Decimal(p.custo) : new Prisma.Decimal(0);
        // Grade: só quando o pedido pede por tamanho E não há estoque (senão não dá p/ mapear tamanhos ao estoque agregado).
        const gradePedida = gradePorProd.get(produtoId);
        const grade = (gradePedida && Object.keys(gradePedida).length && Math.round(emEstoque) <= 0) ? (gradePedida as Prisma.InputJsonValue) : undefined;
        await tx.ordemCompra.create({ data: { numero, fornecedorId: fornId, filialId: pedido.filialId ?? null, produtoId, grade, codigoFornecedor: p.codigoFornecedor ?? codFornPorProd.get(produtoId) ?? null, descricaoFornecedor: p.descricaoFornecedor ?? null, descricao: `${p.codigo} · ${p.descricao}`, quantidade: new Prisma.Decimal(falta), unidade: p.unidadeComercial ?? 'UN', valor: custo.mul(falta), status: 'aguardando', motivo } });
        ocNumero = numero;
        ocs.push(numero);
      }
      faltas.push({ produtoId, codigo: p.codigo, descricao: p.descricao, necessario: Math.round(necessario), emEstoque: Math.round(emEstoque), falta, ocNumero });
    }
    return { faltas, ocs };
  }

  /**
   * CORAÇÃO DO ERP — Gera a Ordem de Produção para um pedido:
   *  1. cliente novo exige peça-piloto liberada (senão bloqueia);
   *  2. calcula o consumo (BOM × quantidade) de cada material;
   *  3. compara com Material.saldo; se faltar, cria OrdemCompra (aguardando) e bloqueia;
   *  4. com material disponível, gera a OP, baixa o saldo e avança o pedido p/ produção.
   * Tudo numa transação.
   */
  async gerarOp(id: number, empresaId: number, parcial = false, usuario?: string) {
    const pedido = await this.findOne(id, empresaId);
    // VENCIMENTO DA OP = o prazo combinado com o cliente.
    //
    // O campo existia e era lido em todo lugar — radar de atraso do painel, fila
    // do PCP, indicadores do BI —, mas NINGUÉM o preenchia: as 246 OPs da base
    // estavam todas sem data. Resultado: a fábrica não enxergava o que estava
    // perto de vencer e o "em atraso" vivia zerado.
    //
    // Aqui vai a data de entrega ao CLIENTE, sem desconto de folga de produção:
    // inventar um "produzir X dias antes" seria chutar o lead time da casa.
    const entregaPrev = pedido.prazoEntrega ?? null;

    // Pré-condições de estado
    if (pedido.etapa === 'orcamento') {
      throw new BadRequestException('Aprove o pedido antes de gerar a OP.');
    }
    // OP com status `aguardando_material` é RESERVA de produção: existe para a fábrica
    // enxergar o que está na fila, mas nada foi cortado ainda. Não conta como "já teve OP"
    // — é justamente ela que vai ser liberada quando o material chegar.
    const opsAguardando = pedido.ops.filter((o) => o.status === 'aguardando_material');
    const opsEmAndamento = pedido.ops.filter((o) => o.status !== 'aguardando_material');

    // Já teve OP → bloqueia, EXCETO quando é produção parcial (falta a OP complementar).
    const emProducaoParcial = (pedido as { producaoParcial?: boolean }).producaoParcial === true;
    if ((['estoque', 'expedicao'].includes(pedido.etapa) || opsEmAndamento.length > 0) && !emProducaoParcial) {
      throw new ConflictException(`Pedido ${pedido.numero} já teve OP gerada.`);
    }

    // 0) Aviso: itens em TEXTO LIVRE (sem produto do catálogo) não têm ficha
    // técnica nem receita de material — não dá para gerar produção deles.
    const itensLivres = pedido.itens.filter((i) => !i.produtoId && i.quantidade > 0);
    if (itensLivres.length) {
      return {
        status: 'itens_livres' as const,
        pedido: { numero: pedido.numero, etapa: pedido.etapa },
        itens: itensLivres.map((i) => i.descricao),
        message:
          `Este pedido tem ${itensLivres.length} item(ns) em texto livre (sem produto do catálogo): ` +
          `${itensLivres.map((i) => `"${i.descricao}"`).join(', ')}. ` +
          'Edite o pedido e vincule cada um a um produto cadastrado antes de gerar a OP — ' +
          'assim a produção puxa a ficha técnica e baixa o material corretamente.',
      };
    }

    // 1) Piloto liberado — exigida só pelos produtos que a casa nunca fez.
    //    Um piloto liberado NESTE pedido vale por todos: é o aceite do cliente.
    const novos = await this.produtosSemHistorico(pedido.itens);
    if (novos.length && !pedido.pilotos.some((p) => p.liberado)) {
      return {
        status: 'bloqueado_piloto' as const,
        pedido: { numero: pedido.numero, etapa: pedido.etapa },
        produtos: novos.map((p) => p.descricao),
        message: motivoPiloto(novos),
      };
    }

    // 2) Separa itens de PRODUÇÃO (geram OP) dos de REVENDA (não geram OP).
    //    Item sem produtoId (sob medida) conta como produção.
    const prodIds = [...new Set(pedido.itens.map((i) => i.produtoId).filter((x): x is number => x != null))];
    const prods = prodIds.length ? await this.prisma.produto.findMany({ where: { id: { in: prodIds } }, select: { id: true, tipo: true, componentes: true } }) : [];
    const tipoDe = new Map(prods.map((p) => [p.id, p.tipo]));
    const compDe = new Map(prods.map((p) => [p.id, p.componentes as { produtoId: number; quantidade: number }[] | null]));
    const ehProducao = (item: (typeof pedido.itens)[number]) => !item.produtoId || tipoDe.get(item.produtoId) !== 'revenda';
    const itensProducao = pedido.itens.filter(ehProducao);
    const itensRevenda = pedido.itens.filter((i) => !ehProducao(i));

    // Só revenda → não gera OP. Mas confere ESTOQUE: se faltar, gera Ordem de Compra
    // e deixa o pedido AGUARDANDO MATERIAL (chegada da mercadoria do fornecedor).
    if (itensProducao.length === 0) {
      const res = await this.prisma.$transaction(async (tx) => {
        const rev = await this.avaliarRevendaTx(tx, empresaId, pedido, itensRevenda);
        if (rev.faltas.length) {
          await tx.pedido.update({ where: { id }, data: { etapa: 'compra', status: 'Aguardando material (revenda)' } });
        } else {
          await tx.pedido.update({ where: { id }, data: { etapa: 'estoque', status: 'Pronto para expedição' } });
        }
        return rev;
      }, PedidosService.TX_PRODUCAO);
      if (res.faltas.length) {
        await this.notificacoes.criar(empresaId, {
          tipo: 'op_nova',
          areas: ['compras', 'pcp', 'producao'],
          titulo: `Aguardando material (revenda) — pedido ${pedido.numero}`,
          mensagem: `${res.faltas.length} produto(s) de revenda sem estoque: ${res.faltas.map((f) => `${f.codigo} falta ${f.falta}`).join(', ')}. Ordem(ns) de compra: ${res.ocs.join(', ') || '—'}. O pedido fatura quando a mercadoria chegar.`,
          refTipo: 'pedido',
          refId: pedido.id,
        });
        return {
          status: 'aguardando_revenda' as const,
          pedido: { numero: pedido.numero, etapa: 'compra' },
          faltas: res.faltas,
          ocs: res.ocs,
          message: `Produto(s) de revenda sem estoque suficiente. Geramos ${res.ocs.length} ordem(ns) de compra e o pedido ficou AGUARDANDO MATERIAL — fatura quando a mercadoria do fornecedor chegar (dar entrada na NF baixa a OC e credita o estoque).`,
        };
      }
      return {
        status: 'sem_producao' as const,
        pedido: { numero: pedido.numero, etapa: 'estoque' },
        revenda: itensRevenda.map((i) => ({ descricao: i.descricao, quantidade: i.quantidade })),
        message: 'Todos os itens são de revenda e há estoque — nenhuma OP necessária. Pedido liberado para expedição.',
      };
    }

    // Expande conjuntos (produtos com componentes) em UNIDADES de produção — 1 OP por unidade.
    type UnidProd = { chave: number; produtoId: number | null; quantidade: number; grade: unknown; cor: string | null };
    let unidades: UnidProd[] = [];
    let ch = 0;
    for (const item of itensProducao) {
      const comps = item.produtoId ? compDe.get(item.produtoId) : null;
      const cor = (item as { cor?: string | null }).cor ?? null;
      if (comps && comps.length) {
        // Conjunto: cada componente tem a SUA cor (camiseta e calça podem diferir).
        // Deixa null p/ a OP herdar a cor do cadastro do próprio componente.
        for (const c of comps) unidades.push({ chave: ch++, produtoId: c.produtoId, quantidade: item.quantidade * (Number(c.quantidade) || 1), grade: item.grade, cor: null });
      } else {
        unidades.push({ chave: ch++, produtoId: item.produtoId ?? null, quantidade: item.quantidade, grade: item.grade, cor });
      }
    }

    // OP COMPLEMENTAR (produção parcial anterior): subtrai o que já foi produzido
    // por produto, deixando só o RESTANTE a produzir agora.
    if (emProducaoParcial && opsEmAndamento.length) {
      const jaProd = new Map<number, number>();
      // Só o que REALMENTE foi para produção desconta do restante — a OP que ainda
      // aguarda material não produziu peça nenhuma.
      for (const o of opsEmAndamento as { produtoId: number | null; quantidade: number }[]) {
        if (o.produtoId != null) jaProd.set(o.produtoId, (jaProd.get(o.produtoId) ?? 0) + o.quantidade);
      }
      for (const u of unidades) {
        if (u.produtoId == null) continue;
        const budget = jaProd.get(u.produtoId) ?? 0;
        if (budget <= 0) continue;
        const tira = Math.min(budget, u.quantidade);
        u.grade = this.escalarGrade(u.grade, u.quantidade > 0 ? (u.quantidade - tira) / u.quantidade : 0);
        u.quantidade -= tira;
        jaProd.set(u.produtoId, budget - tira);
      }
      unidades = unidades.filter((u) => u.quantidade > 0);
      if (!unidades.length) {
        await this.prisma.pedido.update({ where: { id }, data: { producaoParcial: false, etapa: 'producao', status: 'Em produção' } });
        return { status: 'sem_producao' as const, pedido: { numero: pedido.numero, etapa: 'producao' }, message: 'Todas as peças já foram produzidas nas OPs anteriores. Nada restante para produzir.' };
      }
    }

    // Consumo agregado (BOM × quantidade) por unidade de produção (romaneio por unidade).
    // A receita pode apontar para uma FAMÍLIA; aqui ela vira o material da cor do item.
    const necessarioPorMaterial = new Map<number, Prisma.Decimal>();
    const bomPorItem = new Map<number, Array<{ materialId: number; quantidade: Prisma.Decimal; porTamanho: unknown; parte: string | null }>>();
    const semMaterialDaCor: string[] = [];
    // Produto SEM receita: a OP nasce com romaneio vazio e o tecido NUNCA baixa.
    // Isso passava calado — foi assim que o PV126 (Vivara) cortou 1.000 peças sem
    // dar baixa em 1.250 m de ALFAIATARIA TWILL. Agora o aviso sobe junto com as OPs.
    const semReceita: string[] = [];
    // Material principal → emergencial cadastrado na ficha (Consumo.substitutoId).
    const substitutoDe = new Map<number, number>();
    let totalPecas = 0;
    for (const u of unidades) {
      totalPecas += u.quantidade;
      if (!u.produtoId) continue;
      const receita = await this.prisma.consumo.findMany({ where: { produtoId: u.produtoId } });
      for (const r of receita) if (r.materialId && r.substitutoId && r.substitutoId !== r.materialId) substitutoDe.set(r.materialId, r.substitutoId);
      if (!receita.length) {
        const pr = await this.prisma.produto.findUnique({ where: { id: u.produtoId }, select: { codigo: true, descricao: true } });
        const rotulo = pr ? `${pr.codigo} · ${pr.descricao}` : `produto ${u.produtoId}`;
        if (!semReceita.includes(rotulo)) semReceita.push(rotulo);
      }
      const { linhas, faltando } = await this.resolverBom(receita, u.cor);
      bomPorItem.set(u.chave, linhas);
      for (const f of faltando) if (!semMaterialDaCor.includes(f)) semMaterialDaCor.push(f);
      for (const b of linhas) {
        const usa = this.consumoDoItem(b, u);
        const atual = necessarioPorMaterial.get(b.materialId) ?? new Prisma.Decimal(0);
        necessarioPorMaterial.set(b.materialId, atual.plus(usa));
      }
    }
    // Receita pede uma família que não existe naquela cor: a OP não pode sair com o
    // consumo faltando — seria material baixado a menos e corte errado na fábrica.
    if (semMaterialDaCor.length) {
      return {
        status: 'sem_material_da_cor' as const,
        pedido: { numero: pedido.numero, etapa: pedido.etapa },
        faltando: semMaterialDaCor,
        message:
          `A ficha técnica pede ${semMaterialDaCor.length === 1 ? 'um material' : 'materiais'} que não existe(m) na cor do pedido: ` +
          `${semMaterialDaCor.join(' · ')}. Cadastre o material nessa cor (ou aponte a receita para um material específico) e gere a OP de novo.`,
      };
    }

    // 3) Compara com o saldo dos materiais
    const materiais = await this.prisma.material.findMany({
      where: { id: { in: [...necessarioPorMaterial.keys()] } },
    });

    // MATERIAL EMERGENCIAL. A ficha pode trazer, para uma linha, um material de
    // reserva (Oxford no lugar da Alfaiataria Twill, autorizado pelo cliente).
    // Faltando o principal e o reserva cobrindo TUDO o que essas linhas pedem, a OP
    // sai com o reserva no romaneio e baixa dele; o aviso sobe junto. Cobrindo só
    // em parte, nada é trocado: segue a regra normal (OC do principal).
    const trocasEmergenciais: string[] = [];
    if (substitutoDe.size) {
      // O reserva só entra na lista de materiais da OP se for USADO: material na
      // lista sem consumo calculado quebraria a conferência de saldo logo abaixo.
      const faltam = [...new Set(substitutoDe.values())].filter((sid) => !materiais.some((m) => m.id === sid));
      const reservas = new Map(
        (faltam.length ? await this.prisma.material.findMany({ where: { id: { in: faltam } } }) : []).map((m) => [m.id, m]),
      );
      for (const [primId, subId] of substitutoDe) {
        const prim = materiais.find((m) => m.id === primId);
        const sub = materiais.find((m) => m.id === subId) ?? reservas.get(subId);
        const nec = necessarioPorMaterial.get(primId);
        if (!prim || !sub || !nec || !prim.saldo.lessThan(nec)) continue;
        const jaUsaSub = necessarioPorMaterial.get(subId) ?? new Prisma.Decimal(0);
        if (sub.saldo.lessThan(jaUsaSub.plus(nec))) continue;
        for (const linhas of bomPorItem.values()) for (const b of linhas) if (b.materialId === primId) b.materialId = subId;
        necessarioPorMaterial.delete(primId);
        necessarioPorMaterial.set(subId, jaUsaSub.plus(nec));
        if (!materiais.some((m) => m.id === subId)) materiais.push(sub);
        materiais.splice(materiais.findIndex((m) => m.id === primId), 1);
        trocasEmergenciais.push(
          `${sub.codigo} · ${sub.descricao} no lugar de ${prim.codigo} · ${prim.descricao} (faltavam ${nec.minus(prim.saldo).toFixed(3)} ${prim.unidade})`,
        );
      }
    }
    const faltantes: {
      material: (typeof materiais)[number];
      necessario: Prisma.Decimal;
      faltam: Prisma.Decimal;
    }[] = [];
    for (const material of materiais) {
      const necessario = necessarioPorMaterial.get(material.id)!;
      if (material.saldo.lessThan(necessario)) {
        faltantes.push({ material, necessario, faltam: necessario.minus(material.saldo) });
      }
    }

    // 3b) Faltou material → cria Ordem(ns) de Compra e bloqueia.
    //     IDEMPOTENTE: se o pedido já tem OC aberta (aguardando) para o mesmo
    //     material, NÃO cria outra — evita duplicidade ao reprocessar "Gerar OP"
    //     enquanto o pedido está em 'compra' esperando o material chegar.
    if (faltantes.length > 0) {
      const motivoPedido = `Reposição automática p/ pedido ${pedido.numero}`;

      // ===== PRODUÇÃO PARCIAL: CORTE MAIS RENTÁVEL — maximiza o nº de peças =====
      // Guloso: corta primeiro os tamanhos que gastam MENOS tecido por peça (rendem
      // mais unidades), respeitando a quantidade pedida de cada tamanho e o saldo.
      if (parcial) {
        type Grupo = { u: (typeof unidades)[number]; tam: string | null; pedido: number; consPorMat: Map<number, number> };
        const grupos: Grupo[] = [];
        for (const u of unidades) {
          const bom = bomPorItem.get(u.chave) ?? [];
          const grade = u.grade as Record<string, number> | null | undefined;
          if (grade && typeof grade === 'object' && Object.keys(grade).length) {
            for (const [t, q] of Object.entries(grade)) {
              const qn = Number(q) || 0; if (qn <= 0) continue;
              const cpm = new Map<number, number>();
              for (const b of bom) { const porTam = b.porTamanho as Record<string, number> | null | undefined; const c = Number((porTam && (porTam[t.toUpperCase()] ?? porTam[t])) ?? Number(b.quantidade)); if (c > 0) cpm.set(b.materialId, c); }
              grupos.push({ u, tam: t, pedido: qn, consPorMat: cpm });
            }
          } else {
            const cpm = new Map<number, number>();
            for (const b of bom) { const c = Number(b.quantidade); if (c > 0) cpm.set(b.materialId, c); }
            grupos.push({ u, tam: null, pedido: u.quantidade, consPorMat: cpm });
          }
        }
        // Ordena por consumo total por peça (asc): peça mais "barata" de tecido primeiro.
        grupos.sort((a, b) => [...a.consPorMat.values()].reduce((s, x) => s + x, 0) - [...b.consPorMat.values()].reduce((s, x) => s + x, 0));
        const remanescente = new Map<number, number>();
        const saldoDe = (mid: number) => { const m = materiais.find((x) => x.id === mid); return m ? Number(m.saldo) : 0; };
        for (const g of grupos) for (const mid of g.consPorMat.keys()) if (!remanescente.has(mid)) remanescente.set(mid, saldoDe(mid));
        const cortePorUnidade = new Map<(typeof unidades)[number], { grade: Record<string, number>; total: number }>();
        for (const g of grupos) {
          let max = g.pedido;
          for (const [mid, cons] of g.consPorMat) if (cons > 0) max = Math.min(max, Math.floor((remanescente.get(mid) ?? 0) / cons));
          if (max <= 0) continue;
          for (const [mid, cons] of g.consPorMat) remanescente.set(mid, (remanescente.get(mid) ?? 0) - cons * max);
          const cur = cortePorUnidade.get(g.u) ?? { grade: {}, total: 0 };
          if (g.tam) cur.grade[g.tam] = (cur.grade[g.tam] ?? 0) + max;
          cur.total += max;
          cortePorUnidade.set(g.u, cur);
        }
        const parciais = [...cortePorUnidade.entries()]
          .map(([u, v]) => ({ ...u, quantidade: v.total, grade: (Object.keys(v.grade).length ? v.grade : undefined) as Record<string, number> | undefined }))
          .filter((u) => u.quantidade > 0);
        const totalParcial = parciais.reduce((s, u) => s + u.quantidade, 0);
        const totalPedido = unidades.reduce((s, u) => s + u.quantidade, 0);
        const ratio = totalPedido > 0 ? totalParcial / totalPedido : 0;
        if (totalParcial > 0) {
          const necessarioParcial = new Map<number, Prisma.Decimal>();
          for (const u of parciais) {
            for (const b of bomPorItem.get(u.chave) ?? []) {
              necessarioParcial.set(b.materialId, (necessarioParcial.get(b.materialId) ?? new Prisma.Decimal(0)).plus(this.consumoDoItem(b, u)));
            }
          }
          const ocsAbertas = await this.prisma.ordemCompra.findMany({ where: { status: 'aguardando', motivo: motivoPedido, materialId: { in: faltantes.map((f) => f.material.id) } } });
          const jaComOC = new Set(ocsAbertas.map((o) => o.materialId));
          const aCriar = faltantes.filter((f) => !jaComOC.has(f.material.id));
          // Mesma regra do passo 4: a reserva que já existia vira a OP parcial. O
          // pareamento é feito aqui fora — dentro da transação só sobra a escrita.
          const reservaParcial = new Map<string, (typeof opsAguardando)[number][]>();
          for (const o of opsAguardando) {
            const k = `${o.produtoId ?? 'x'}|${(o.cor ?? '').toUpperCase()}`;
            const fila = reservaParcial.get(k) ?? []; fila.push(o); reservaParcial.set(k, fila);
          }
          const planoParcial = parciais.map((u) => {
            const bom = u.produtoId ? bomPorItem.get(u.chave) ?? [] : [];
            const romaneio = bom.map((b) => { const m = materiais.find((x) => x.id === b.materialId)!; return { materialId: b.materialId, codigo: m.codigo, descricao: m.descricao, localizacao: m.localizacao ?? null, quantidade: Number(this.consumoDoItem(b, u).toFixed(4)), unidade: m.unidade, conferido: false }; });
            const chave = `${u.produtoId ?? 'x'}|${(u.cor ?? '').toUpperCase()}`;
            return {
              reservaId: reservaParcial.get(chave)?.shift()?.id ?? null,
              dados: { produtoId: u.produtoId ?? null, cor: u.cor, quantidade: u.quantidade, status: 'a_iniciar' as const, pilotoLiberado: true, progresso: 0, entregaPrev, gradeTamanhos: (u.grade as Prisma.InputJsonValue | null) ?? Prisma.DbNull, romaneioMateriais: romaneio as Prisma.InputJsonValue, corteParcial: true, corteObs: 'CORTE OTIMIZADO (parcial) — priorize os TAMANHOS MENORES desta grade. Estoque parcial: corte primeiro os tamanhos menores (rendem mais peças por metro). O restante sai na OP complementar quando o tecido chegar.' },
            };
          });
          // A reserva não usada continua na fila: é o restante que espera o material.
          const naFila = [...reservaParcial.values()].flat().map((o) => o.id);

          const res = await this.prisma.$transaction(async (tx) => {
            for (const [mid, nec] of necessarioParcial) await tx.material.update({ where: { id: mid }, data: { saldo: { decrement: nec } } });
            await this.registrarConsumoOp(tx, empresaId, necessarioParcial, materiais, pedido.numero, usuario);
            type OpResumo = { id: number; numero: string; quantidade: number };
            const porPosicao = new Array<OpResumo | undefined>(planoParcial.length);
            for (let i = 0; i < planoParcial.length; i++) {
              const p = planoParcial[i];
              if (p.reservaId == null) continue;
              const op = await tx.oP.update({ where: { id: p.reservaId }, data: p.dados });
              porPosicao[i] = { id: op.id, numero: op.numero, quantidade: op.quantidade };
            }
            const semReserva = planoParcial.map((p, i) => ({ p, i })).filter((x) => x.p.reservaId == null);
            if (semReserva.length) {
              const numeros = await this.gerarNumerosOP(tx, semReserva.length);
              const novasOps = await tx.oP.createManyAndReturn({
                data: semReserva.map(({ p }, k) => ({ numero: numeros[k], pedidoId: pedido.id, filialId: pedido.filialId, ...p.dados })),
                select: { id: true, numero: true, quantidade: true },
              });
              novasOps.forEach((op, k) => { porPosicao[semReserva[k].i] = op; });
            }
            const ops = porPosicao.filter((o): o is OpResumo => o != null);
            if (naFila.length) {
              await tx.oP.updateMany({ where: { id: { in: naFila } }, data: { corteObs: 'AGUARDANDO MATERIAL — restante do pedido; a parte coberta pelo estoque saiu na OP parcial.' } });
            }
            const criadas: { numero: string }[] = [];
            if (aCriar.length) {
              const forn = await this.fornecedorPlaceholder(tx, empresaId);
              const numerosOC = await this.gerarNumerosOC(tx, aCriar.length);
              await tx.ordemCompra.createMany({ data: aCriar.map((f, i) => ({ numero: numerosOC[i], fornecedorId: forn.id, filialId: pedido.filialId ?? null, materialId: f.material.id, descricao: f.material.descricao, quantidade: f.faltam, unidade: f.material.unidade, valor: f.faltam.mul(f.material.custo), status: 'aguardando', motivo: motivoPedido })) });
              criadas.push(...numerosOC.map((numero) => ({ numero })));
            }
            await tx.pedido.update({ where: { id }, data: { etapa: 'producao', status: 'Em produção (parcial)', producaoParcial: true } });
            return { ops, ocs: criadas.length + ocsAbertas.length };
          }, PedidosService.TX_PRODUCAO);
          await this.notificarOpsGeradas(empresaId, pedido, res.ops);
          return {
            status: 'op_parcial' as const,
            emergencial: trocasEmergenciais,
            pedido: { numero: pedido.numero, etapa: 'producao' },
            produzir: totalParcial,
            cobertura: Math.round(ratio * 100),
            ops: res.ops,
            ocs: res.ocs,
            message: `Produção PARCIAL liberada: ${totalParcial} peça(s) com o estoque atual (${Math.round(ratio * 100)}%). ${res.ocs} OC(s) do restante mantida(s). Gere a OP complementar quando o material chegar.`,
            semReceita,
            avisoReceita: semReceita.length
              ? `${semReceita.length === 1 ? 'Este produto não tem' : 'Estes produtos não têm'} ficha de consumo (receita) cadastrada: ${semReceita.join(' · ')}. `
                + 'A OP sai com o romaneio de materiais VAZIO e o tecido NÃO baixa do estoque.'
              : null,
          };
        }
        // ratio cobre 0 peça → cai no bloqueio normal abaixo.
      }

      const ocsAbertas = await this.prisma.ordemCompra.findMany({
        where: { status: 'aguardando', motivo: motivoPedido, materialId: { in: faltantes.map((f) => f.material.id) } },
      });
      const jaComOC = new Set(ocsAbertas.map((o) => o.materialId));
      const aCriar = faltantes.filter((f) => !jaComOC.has(f.material.id));

      // A OP NASCE MESMO SEM MATERIAL, como `aguardando_material`. Sem isso o pedido
      // sumia da fila da fábrica: só existia a OC e ninguém via que havia produção
      // contratada esperando insumo. O saldo NÃO é baixado aqui (não há o que baixar);
      // a baixa acontece quando a OP é liberada, no passo 4.
      const opsReserva = opsAguardando.length
        ? { criadas: [] as { id: number; numero: string; status: string; quantidade: number; produtoId: number | null }[], reaproveitadas: opsAguardando.length }
        : { criadas: [], reaproveitadas: 0 };

      // Monta as linhas FORA da transação (é só cálculo em memória): dentro dela sobram
      // poucas idas ao banco, em vez de duas por OP.
      const linhasOp = opsAguardando.length
        ? []
        : unidades.map((u) => {
            const bom = u.produtoId ? bomPorItem.get(u.chave) ?? [] : [];
            const romaneio = bom.map((b) => {
              const m = materiais.find((x) => x.id === b.materialId)!;
              return { materialId: b.materialId, codigo: m.codigo, descricao: m.descricao, localizacao: m.localizacao ?? null, quantidade: Number(this.consumoDoItem(b, u).toFixed(4)), unidade: m.unidade, conferido: false };
            });
            const faltaDaUnidade = faltantes
              .filter((f) => bom.some((b) => b.materialId === f.material.id))
              .map((f) => `${f.material.descricao}: falta ${f.faltam.toFixed(3)} ${f.material.unidade}`);
            return {
              pedidoId: pedido.id,
              filialId: pedido.filialId,
              produtoId: u.produtoId ?? null,
              cor: u.cor,
              quantidade: u.quantidade,
              status: 'aguardando_material' as const,
              pilotoLiberado: true,
              progresso: 0,
              entregaPrev,
              gradeTamanhos: (u.grade as Prisma.InputJsonValue | null) ?? Prisma.DbNull,
              romaneioMateriais: romaneio as Prisma.InputJsonValue,
              corteObs: faltaDaUnidade.length
                ? `AGUARDANDO MATERIAL — não inicie o corte. ${faltaDaUnidade.join(' · ')}. OC(s) em aberto; a OP libera quando o material entrar.`
                : 'AGUARDANDO MATERIAL — não inicie o corte até o insumo entrar.',
            };
          });

      const novas = await this.prisma.$transaction(async (tx) => {
        let criadas: Awaited<ReturnType<typeof tx.ordemCompra.createManyAndReturn>> = [];
        if (aCriar.length > 0) {
          const fornecedor = await this.fornecedorPlaceholder(tx, empresaId);
          const numerosOC = await this.gerarNumerosOC(tx, aCriar.length);
          criadas = await tx.ordemCompra.createManyAndReturn({
            data: aCriar.map((f, i) => ({
              numero: numerosOC[i],
              fornecedorId: fornecedor.id,
              filialId: pedido.filialId ?? null,
              materialId: f.material.id,
              descricao: f.material.descricao,
              quantidade: f.faltam,
              unidade: f.material.unidade,
              valor: f.faltam.mul(f.material.custo),
              status: 'aguardando',
              motivo: motivoPedido,
            })),
          });
        }
        // Idempotente: se a reserva já existe (reprocessar "Gerar OP" enquanto espera),
        // não duplica.
        if (linhasOp.length) {
          const numerosOP = await this.gerarNumerosOP(tx, linhasOp.length);
          const criadasOp = await tx.oP.createManyAndReturn({
            data: linhasOp.map((l, i) => ({ ...l, numero: numerosOP[i] })),
            select: { id: true, numero: true, status: true, quantidade: true, produtoId: true },
          });
          opsReserva.criadas.push(...criadasOp);
        }
        if (pedido.etapa !== 'compra') {
          await tx.pedido.update({
            where: { id },
            data: { etapa: 'compra', status: 'Aguardando material' },
          });
        }
        return criadas;
      }, PedidosService.TX_PRODUCAO);

      if (opsReserva.criadas.length) {
        await this.notificarOpsGeradas(empresaId, pedido, opsReserva.criadas, 'aguardando_material');
      }

      const todasOCs = [...ocsAbertas, ...novas];
      const rotuloOps = opsReserva.criadas.length
        ? ` ${opsReserva.criadas.length} OP(s) criada(s) em AGUARDANDO MATERIAL (${opsReserva.criadas.map((o) => o.numero).join(', ')}) — já aparecem na fila da produção.`
        : opsReserva.reaproveitadas
          ? ` ${opsReserva.reaproveitadas} OP(s) já estavam aguardando material — nenhuma duplicada.`
          : '';
      return {
        status: 'bloqueado_material' as const,
        emergencial: trocasEmergenciais,
        pedido: { numero: pedido.numero, etapa: 'compra' },
        ocsNovas: novas.length,
        ocsExistentes: ocsAbertas.length,
        ops: [...opsReserva.criadas, ...opsAguardando.map((o) => ({ id: o.id, numero: o.numero, status: o.status, quantidade: o.quantidade }))]
          .map((o) => ({ id: o.id, numero: o.numero, status: o.status, quantidade: o.quantidade })),
        message: (novas.length
          ? `Faltou material: ${novas.length} ordem(ns) de compra gerada(s)${ocsAbertas.length ? ` (${ocsAbertas.length} já existia(m), não duplicadas)` : ''}. Pedido aguardando material.`
          : `Já existe(m) ${ocsAbertas.length} ordem(ns) de compra aberta(s) para este pedido — aguardando o material chegar. Nenhuma OC duplicada foi criada.`) + rotuloOps,
        faltantes: faltantes.map((f) => ({
          materialCodigo: f.material.codigo,
          descricao: f.material.descricao,
          necessario: f.necessario.toFixed(3),
          saldo: f.material.saldo.toFixed(3),
          faltam: f.faltam.toFixed(3),
          unidade: f.material.unidade,
        })),
        ordensCompra: todasOCs.map((o) => ({
          numero: o.numero,
          material: o.descricao,
          quantidade: o.quantidade.toFixed(3),
          valor: o.valor.toFixed(2),
          status: o.status,
        })),
      };
    }

    // 4) Material disponível → baixa saldo, gera UMA OP POR ITEM de produção e avança o pedido

    // Pareamento reserva↔unidade feito ANTES da transação (é só memória). Se o pedido já
    // tinha OP em `aguardando_material`, ela é LIBERADA em vez de uma nova ser criada —
    // senão o material chegaria e a fábrica veria a OP duplicada. FILA por produto+cor,
    // não um só: o mesmo produto aparece mais de uma vez no pedido (grade normal e grade
    // de tamanhos especiais), e cada ocorrência tem a sua OP.
    const reservaPorChave = new Map<string, (typeof opsAguardando)[number][]>();
    for (const o of opsAguardando) {
      const k = `${o.produtoId ?? 'x'}|${(o.cor ?? '').toUpperCase()}`;
      const fila = reservaPorChave.get(k) ?? [];
      fila.push(o);
      reservaPorChave.set(k, fila);
    }
    const plano = unidades.map((u) => {
      // Romaneio da unidade = BOM do produto × quantidade (por tamanho quando houver).
      const bom = u.produtoId ? bomPorItem.get(u.chave) ?? [] : [];
      const romaneio = bom.map((b) => {
        const m = materiais.find((x) => x.id === b.materialId)!;
        return { materialId: b.materialId, codigo: m.codigo, descricao: m.descricao, localizacao: m.localizacao ?? null, quantidade: Number(this.consumoDoItem(b, u).toFixed(4)), unidade: m.unidade, conferido: false };
      });
      const chave = `${u.produtoId ?? 'x'}|${(u.cor ?? '').toUpperCase()}`;
      const reserva = reservaPorChave.get(chave)?.shift();
      return {
        reservaId: reserva?.id ?? null,
        dados: {
          produtoId: u.produtoId ?? null,
          cor: u.cor,
          quantidade: u.quantidade,
          status: 'a_iniciar' as const,
          pilotoLiberado: true,
          progresso: 0,
          entregaPrev,
          gradeTamanhos: (u.grade as Prisma.InputJsonValue | null) ?? Prisma.DbNull,
          romaneioMateriais: romaneio as Prisma.InputJsonValue,
        },
      };
    });
    // Reserva que sobrou (item saiu do pedido enquanto esperava) não fica órfã na fila.
    const sobras = [...reservaPorChave.values()].flat().map((o) => o.id);

    const resultado = await this.prisma.$transaction(async (tx) => {
      for (const [materialId, necessario] of necessarioPorMaterial) {
        await tx.material.update({
          where: { id: materialId },
          data: { saldo: { decrement: necessario } },
        });
      }
      // Fica indexado pela posição do plano para a ordem das OPs continuar a do pedido.
      type OpResumo = { id: number; numero: string; status: string; quantidade: number; produtoId: number | null };
      const porPosicao = new Array<OpResumo | undefined>(plano.length);
      for (let i = 0; i < plano.length; i++) {
        const p = plano[i];
        if (p.reservaId == null) continue;
        const op = await tx.oP.update({ where: { id: p.reservaId }, data: { ...p.dados, corteObs: null } });
        porPosicao[i] = { id: op.id, numero: op.numero, status: op.status, quantidade: op.quantidade, produtoId: op.produtoId };
      }
      const semReserva = plano.map((p, i) => ({ p, i })).filter((x) => x.p.reservaId == null);
      if (semReserva.length) {
        const numeros = await this.gerarNumerosOP(tx, semReserva.length);
        const novasOps = await tx.oP.createManyAndReturn({
          data: semReserva.map(({ p }, k) => ({ numero: numeros[k], pedidoId: pedido.id, filialId: pedido.filialId, ...p.dados })),
          select: { id: true, numero: true, status: true, quantidade: true, produtoId: true },
        });
        // createManyAndReturn devolve na ordem em que foi enviado.
        novasOps.forEach((op, k) => { porPosicao[semReserva[k].i] = op; });
      }
      const opsCriadas = porPosicao.filter((o): o is OpResumo => o != null);
      if (sobras.length) await tx.oP.deleteMany({ where: { id: { in: sobras } } });
      await tx.pedido.update({
        where: { id },
        data: { etapa: 'producao', status: 'Em produção', producaoParcial: false },
      });
      await this.registrarConsumoOp(tx, empresaId, necessarioPorMaterial, materiais, pedido.numero, usuario);
      return opsCriadas;
    }, PedidosService.TX_PRODUCAO);

    await this.notificarOpsGeradas(empresaId, pedido, resultado);

    return {
      status: 'op_gerada' as const,
      emergencial: trocasEmergenciais,
      pedido: { numero: pedido.numero, etapa: 'producao' },
      ops: resultado.map((o) => ({ id: o.id, numero: o.numero, status: o.status, quantidade: o.quantidade })),
      op: resultado[0] ? { numero: resultado[0].numero, status: resultado[0].status, quantidade: resultado[0].quantidade } : null,
      revenda: itensRevenda.map((i) => ({ descricao: i.descricao, quantidade: i.quantidade })),
      consumo: [...necessarioPorMaterial.entries()].map(([materialId, q]) => {
        const m = materiais.find((x) => x.id === materialId)!;
        return { material: m.codigo, descricao: m.descricao, baixado: q.toFixed(3), unidade: m.unidade };
      }),
      // PRONTA ENTREGA: o que já está no armazém e poderia sair sem produzir.
      // Vai como aviso, não como desconto automático: só quem olha a prateleira
      // sabe se a etiqueta corresponde a uma peça de verdade — e corrigir uma OP
      // encolhida por engano custa muito mais do que separar à mão.
      ...(await this.prontaEntregaDoPedido(pedido, empresaId)),
      semReceita,
      avisoReceita: semReceita.length
        ? `${semReceita.length === 1 ? 'Este produto não tem' : 'Estes produtos não têm'} ficha de consumo (receita) cadastrada: ${semReceita.join(' · ')}. `
          + 'A OP sai com o romaneio de materiais VAZIO e o tecido NÃO baixa do estoque. '
          + 'Cadastre o consumo em Produto › Consumo e gere a OP de novo para a baixa sair certa.'
        : null,
    };
  }

  /**
   * Quanto do pedido já está no armazém, por item e tamanho — e onde.
   *
   * Serve para não mandar produzir o que já existe. Volta como aviso: a decisão
   * de separar em vez de produzir depende de alguém confirmar que a etiqueta
   * corresponde a uma peça na prateleira.
   */
  private async prontaEntregaDoPedido(
    pedido: { id: number; itens: Array<{ id: number; produtoId: number | null; descricao: string; cor: string | null; quantidade: number; quantidadeExpedida: number; grade: unknown; gradeExpedida: unknown }> },
    empresaId: number,
  ) {
    const ids = [...new Set(pedido.itens.map((i) => i.produtoId).filter((x): x is number => x != null))];
    if (!ids.length) return { prontaEntrega: [], avisoProntaEntrega: null };
    const disp = await this.estoque.prontaEntrega(empresaId, ids, pedido.id);

    const linhas: Array<{ item: string; cor: string | null; tamanho: string | null; falta: number; emEstoque: number; separar: number; locais: Array<{ endereco: string; quantidade: number }> }> = [];
    let total = 0;
    for (const it of pedido.itens) {
      if (it.produtoId == null) continue;
      const g = (it.grade as Record<string, number> | null) ?? null;
      const e = (it.gradeExpedida as Record<string, number> | null) ?? {};
      const porTam: Array<[string | null, number]> = g && Object.keys(g).length
        ? Object.entries(g).map(([t, q]) => [t, Number(q) - Number(e[t] ?? 0)])
        : [[null, it.quantidade - it.quantidadeExpedida]];
      for (const [tam, falta] of porTam) {
        if (falta <= 0) continue;
        const d = disp.find((x) => x.produtoId === it.produtoId
          && (x.cor ?? '') === (it.cor ?? '')
          && (x.tamanho ?? '') === (tam ?? ''));
        const emEstoque = d?.separavel ?? 0;
        if (!emEstoque) continue;
        const separar = Math.min(falta, emEstoque);
        total += separar;
        linhas.push({ item: it.descricao, cor: it.cor, tamanho: tam, falta, emEstoque, separar, locais: d?.locais ?? [] });
      }
    }
    if (!total) return { prontaEntrega: [], avisoProntaEntrega: null };
    const resumo = linhas.map((l) => `${l.tamanho ?? 'ÚNICO'}: ${l.separar}`).join(' · ');
    return {
      prontaEntrega: linhas,
      avisoProntaEntrega:
        `${total} peça(s) deste pedido JÁ ESTÃO no armazém (${resumo}) e podem ser separadas sem produzir. `
        + 'Confira na prateleira e expeça essas antes — a OP continua cobrindo o pedido inteiro, '
        + 'porque só quem olha a peça sabe se a etiqueta tem lastro.',
    };
  }

  // ===== Helpers =====

  /**
   * Registra a SAÍDA do material consumido pela OP no histórico de movimentações.
   *
   * O saldo já era decrementado, mas sem movimento: o material ficava com um saldo
   * que ninguém conseguia explicar nem auditar (o ALFAIATARIA TWILL do PV126 tinha
   * saldo 1.500 e ZERO movimentos). Falha aqui não derruba a geração da OP — o
   * consumo é o que importa; o histórico é registro.
   */
  private async registrarConsumoOp(
    tx: Prisma.TransactionClient,
    empresaId: number,
    necessario: Map<number, Prisma.Decimal>,
    materiais: Array<{ id: number; codigo: string; saldo: Prisma.Decimal; unidade: string }>,
    documento: string,
    usuario?: string,
  ) {
    if (!necessario.size) return;
    const linhas = [...necessario.entries()].map(([materialId, q]) => {
      const m = materiais.find((x) => x.id === materialId);
      return {
        empresaId, materialId, tipo: 'saida',
        quantidade: new Prisma.Decimal(q.toFixed(3)),
        unidade: m?.unidade ?? 'un',
        // saldoApos = o saldo lido antes menos o que esta transação baixou.
        saldoApos: new Prisma.Decimal((Number(m?.saldo ?? 0) - Number(q)).toFixed(3)),
        origem: 'consumo_op', documento,
        obs: 'Consumo de produção (geração de OP)',
        criadoPor: usuario ?? null,
      };
    });
    await tx.movimentoMaterial.createMany({ data: linhas }).catch(() => undefined);
  }

  /**
   * Consumo total de um material para o item do pedido.
   * Se a BOM tem consumo POR TAMANHO e o item tem grade, soma tamanho×metros por tamanho;
   * senão, usa o consumo padrão × quantidade do item.
   */
  /** Escala uma grade de tamanhos por um fator (0..1), arredondando p/ baixo por tamanho. */
  private escalarGrade(grade: unknown, fator: number): unknown {
    const g = grade as Record<string, number> | null | undefined;
    if (!g || typeof g !== 'object') return undefined;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(g)) { const n = Math.floor((Number(v) || 0) * fator); if (n > 0) out[k] = n; }
    return Object.keys(out).length ? out : undefined;
  }

  /**
   * Resolve as linhas de receita que apontam para uma FAMÍLIA (sem cor) no material
   * concreto, usando a cor do item do pedido. É o que permite cadastrar a receita
   * uma vez por artigo em vez de uma por cor.
   * Linha sem material e sem família resolvida fica de fora e é devolvida em
   * `faltando` — a OP precisa dizer o que não achou, não sumir com o consumo.
   */
  private async resolverBom(
    bom: Array<{ materialId: number | null; familia: string | null; parte: string | null; quantidade: Prisma.Decimal; porTamanho: unknown; unidade: string }>,
    cor: string | null,
  ): Promise<{ linhas: Array<{ materialId: number; quantidade: Prisma.Decimal; porTamanho: unknown; parte: string | null }>; faltando: string[] }> {
    const linhas: Array<{ materialId: number; quantidade: Prisma.Decimal; porTamanho: unknown; parte: string | null }> = [];
    const faltando: string[] = [];
    const norm = (s: string | null | undefined) =>
      String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
    const corItem = norm(cor);

    for (const b of bom) {
      if (b.materialId) { linhas.push({ materialId: b.materialId, quantidade: b.quantidade, porTamanho: b.porTamanho, parte: b.parte }); continue; }
      if (!b.familia) continue;
      const candidatos = await this.prisma.material.findMany({
        where: { familia: b.familia },
        select: { id: true, cor: true, descricao: true },
      });
      const achado = corItem
        ? candidatos.find((m) => norm(m.cor) === corItem)
        : (candidatos.length === 1 ? candidatos[0] : undefined);
      if (achado) linhas.push({ materialId: achado.id, quantidade: b.quantidade, porTamanho: b.porTamanho, parte: b.parte });
      else faltando.push(`${b.familia}${cor ? ' na cor ' + cor : ' (item sem cor definida)'}`);
    }
    return { linhas, faltando };
  }

  private consumoDoItem(b: { quantidade: Prisma.Decimal; porTamanho?: unknown }, item: { quantidade: number; grade?: unknown }): Prisma.Decimal {
    const porTam = b.porTamanho as Record<string, number> | null | undefined;
    const grade = item.grade as Record<string, number> | null | undefined;
    if (porTam && grade && typeof grade === 'object') {
      let total = new Prisma.Decimal(0);
      for (const [tam, qtd] of Object.entries(grade)) {
        const q = Number(qtd) || 0;
        const consumoTam = Number(porTam[String(tam).toUpperCase()] ?? porTam[String(tam)] ?? 0);
        if (q > 0 && consumoTam > 0) total = total.plus(new Prisma.Decimal(consumoTam).mul(q));
      }
      if (total.greaterThan(0)) return total;
    }
    return b.quantidade.mul(item.quantidade);
  }

  /** Normaliza a grade de tamanhos do item; se houver, a quantidade = soma da grade. */
  private normalizarGrade(item: { grade?: Record<string, number>; quantidade: number }): { grade?: Prisma.InputJsonValue; quantidade: number } {
    const g = item.grade;
    if (g && typeof g === 'object') {
      const limpa: Record<string, number> = {};
      let soma = 0;
      for (const [t, q] of Object.entries(g)) {
        const n = Math.round(Number(q));
        if (t && Number.isFinite(n) && n > 0) { limpa[String(t).toUpperCase()] = n; soma += n; }
      }
      if (soma > 0) return { grade: limpa, quantidade: soma };
    }
    return { grade: undefined, quantidade: item.quantidade };
  }

  /** Tamanhos que usam a tabela de preço especial (ex.: "G1,G2,G3,G4,G5"). */
  static tamsEspeciais(produto: Produto | null): string[] {
    return produto?.tamsEspeciais
      ? String(produto.tamsEspeciais).split(/[,;/.\s]+/).map((s) => s.trim().toUpperCase()).filter(Boolean)
      : [];
  }

  /**
   * Preço unitário de um tamanho. A faixa especial do cadastro só substitui o preço
   * digitado quando a grade da linha MISTURA tamanho normal e especial — ver
   * preco-faixa.util. Numa linha de uma faixa só, o preço digitado é o preço.
   */
  static precoTamanho(
    produto: Produto | null,
    valorUnitBase: Prisma.Decimal,
    tam: string,
    grade?: Record<string, number> | null,
  ): Prisma.Decimal {
    return precoDoTamanho(produto, valorUnitBase, tam, gradeMista(produto, grade ?? { [tam]: 1 }));
  }

  /** Subtotal do item respeitando as faixas de preço por tamanho (quando há grade). */
  private subtotalItem(
    produto: Produto | null,
    valorUnitBase: Prisma.Decimal,
    grade: Prisma.InputJsonValue | undefined,
    quantidade: number,
  ): Prisma.Decimal {
    return subtotalDaGrade(produto, valorUnitBase, grade as Record<string, number> | undefined, quantidade);
  }

  /** Resolve a filial emissora: a informada (validada) ou a matriz da empresa. */
  private async resolverFilial(empresaId: number, filialId?: number): Promise<number | null> {
    if (filialId) {
      const f = await this.prisma.filial.findUnique({ where: { id: filialId } });
      if (!f || f.empresaId !== empresaId) throw new NotFoundException(`Filial ${filialId} não encontrada.`);
      if (!f.ativa) throw new BadRequestException('Filial inativa — escolha uma filial ativa.');
      return f.id;
    }
    const matriz = await this.prisma.filial.findFirst({ where: { empresaId, matriz: true }, orderBy: { id: 'asc' } });
    return matriz?.id ?? null;
  }

  private async gerarNumeroPedido(empresaId: number): Promise<string> {
    const existentes = await this.prisma.pedido.findMany({
      where: { empresaId },
      select: { numero: true },
    });
    return proximoSequencial('PV', existentes.map((p) => p.numero), { pad: 2 });
  }

  /**
   * N números de OP numa ÚNICA leitura. Pedir um número por vez custava
   * uma varredura da tabela inteira por OP — num pedido de 14 itens são 14 varreduras
   * dentro da transação, e no Neon (pooled) isso estoura o tempo dela (P2028 → 500).
   */
  private async gerarNumerosOP(tx: Prisma.TransactionClient, quantos: number): Promise<string[]> {
    const existentes = (await tx.oP.findMany({ select: { numero: true } })).map((o) => o.numero);
    const numeros: string[] = [];
    for (let i = 0; i < quantos; i++) {
      numeros.push(proximoSequencial('OP', [...existentes, ...numeros], { pad: 4, separador: '-' }));
    }
    return numeros;
  }

  /** Idem para ordens de compra. */
  private async gerarNumerosOC(tx: Prisma.TransactionClient, quantos: number): Promise<string[]> {
    const existentes = (await tx.ordemCompra.findMany({ select: { numero: true } })).map((o) => o.numero);
    const numeros: string[] = [];
    for (let i = 0; i < quantos; i++) {
      numeros.push(proximoSequencial('OC', [...existentes, ...numeros], { pad: 4, separador: '-' }));
    }
    return numeros;
  }

  /**
   * Folga para as transações de produção. O banco é o Neon via pgbouncer numa instância
   * que hiberna: os 2 s / 5 s padrão do Prisma não cobrem uma conexão que precisa acordar.
   */
  private static readonly TX_PRODUCAO = { maxWait: 15_000, timeout: 30_000 } as const;

  private async gerarNumeroOC(tx: Prisma.TransactionClient): Promise<string> {
    const existentes = await tx.ordemCompra.findMany({ select: { numero: true } });
    return proximoSequencial('OC', existentes.map((o) => o.numero), { pad: 4, separador: '-' });
  }

  /** Fornecedor "A DEFINIR" para OCs automáticas (compras ajusta depois). */
  private async fornecedorPlaceholder(tx: Prisma.TransactionClient, empresaId: number) {
    const existente = await tx.fornecedor.findFirst({
      where: { empresaId, nome: 'A DEFINIR' },
    });
    if (existente) return existente;
    return tx.fornecedor.create({
      data: { empresaId, nome: 'A DEFINIR', tipo: 'Reposição automática' },
    });
  }
}
