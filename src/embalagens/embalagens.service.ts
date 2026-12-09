import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { resolverItensDaExpedicao } from '../expedicoes/itens-expedicao';
import { LIMITE_VOLUME } from '../expedicoes/expedicoes.service';
import { AuthUser } from '../auth/auth.types';
import { pedidoEhDaCarteira } from '../common/rbac/carteira';
import { ItemPlano, TipoVolume, conformidadeDoProduto } from './plano-embalagem';
import { carregarPlano, cotacaoDoPedido, oQueFaltaNoPlano, tipoVolume } from './cotacao-frete';
import { QUANDO_FALTAR_CADASTRO, regrasDaPolitica } from './politica-texto';

@Injectable()
export class EmbalagensService {
  constructor(private readonly prisma: PrismaService) {}

  findAll(empresaId: number) {
    return this.prisma.embalagem.findMany({ where: { empresaId, ativo: true }, orderBy: [{ tipo: 'asc' }, { nome: 'asc' }] });
  }

  async salvar(empresaId: number, dto: { id?: number; tipo?: string; nome?: string; pesoVazio?: number; comprimento?: number; largura?: number; altura?: number; capacidade?: number }) {
    const data = {
      tipo: dto.tipo === 'fardo' ? 'fardo' : 'caixa',
      nome: (dto.nome || '').trim() || 'Embalagem',
      pesoVazio: new Prisma.Decimal(Number(dto.pesoVazio || 0).toFixed(3)),
      comprimento: dto.comprimento != null ? Math.round(Number(dto.comprimento)) : null,
      largura: dto.largura != null ? Math.round(Number(dto.largura)) : null,
      altura: dto.altura != null ? Math.round(Number(dto.altura)) : null,
      capacidade: dto.capacidade != null ? Math.round(Number(dto.capacidade)) : null,
    };
    if (dto.id) {
      const ex = await this.prisma.embalagem.findUnique({ where: { id: dto.id } });
      if (!ex || ex.empresaId !== empresaId) throw new NotFoundException('Embalagem não encontrada.');
      return this.prisma.embalagem.update({ where: { id: dto.id }, data });
    }
    return this.prisma.embalagem.create({ data: { empresaId, ...data } });
  }

  async remover(empresaId: number, id: number) {
    const ex = await this.prisma.embalagem.findUnique({ where: { id } });
    if (!ex || ex.empresaId !== empresaId) throw new NotFoundException('Embalagem não encontrada.');
    await this.prisma.embalagem.update({ where: { id }, data: { ativo: false } });
    return { ok: true };
  }

  /** Peso líquido/bruto + volumes de um PEDIDO, a partir do peso por tamanho e das
   *  embalagens (caixa/fardo) dos produtos + embalagem unitária global. */
  async pesoDoPedido(empresaId: number, pedidoId: number) {
    const pedido = await this.prisma.pedido.findFirst({ where: { id: pedidoId, empresaId }, include: { itens: true } });
    if (!pedido) throw new NotFoundException('Pedido não encontrado.');
    return this.pesoDosItens(empresaId, pedido.itens.map((i) => ({ produtoId: i.produtoId, quantidade: i.quantidade, grade: i.grade as Record<string, number> | null })), tipoVolume(pedido.embalagemPreferida));
  }

  /**
   * Peso/volumes + O QUE VAI NA NOTA de uma EXPEDIÇÃO — é o que o popup de
   * emissão da NF-e mostra.
   *
   * O popup calculava tudo pelo pedido inteiro: numa expedição de 15 peças de um
   * pedido de 244 ele dizia "244 peças" e a pessoa não tinha como ver, antes de
   * emitir, o que a nota ia levar. Agora a conta é da expedição (retrato ou
   * conferência) e os volumes são os que foram de fato montados na bipagem.
   * Só lê — não grava retrato nem mexe no pedido.
   */
  async pesoDaExpedicao(empresaId: number, expedicaoId: number) {
    const exp = await this.prisma.expedicao.findUnique({ where: { id: expedicaoId }, omit: { canhotoImg: true } });
    const dono = exp ? await this.prisma.cliente.findUnique({ where: { id: exp.clienteId }, select: { empresaId: true } }) : null;
    if (!exp || !dono || dono.empresaId !== empresaId) throw new NotFoundException('Expedição não encontrada.');
    const pedido = exp.pedidoId
      ? await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, include: { itens: true } })
      : null;
    const r = await resolverItensDaExpedicao(this.prisma, exp, pedido);
    const peso = await this.pesoDosItens(empresaId, r.itens.map((i) => ({ produtoId: i.produtoId, quantidade: i.quantidade, grade: i.grade ?? null })), tipoVolume(pedido?.embalagemPreferida));
    // Volumes: os que a conferência montou (caixa/fardo com peça dentro) valem
    // mais do que a estimativa pelo cadastro de embalagem.
    const montados = ((exp.caixas as Array<{ pecas?: number }> | null) ?? []).filter((c) => (Number(c.pecas) || 0) > 0).length;
    // Mesmo valor que a NF usa: pedido inteiro = total do pedido; senão, soma dos itens.
    const valor = r.origem === 'pedido' && pedido
      ? Number(pedido.valorTotal)
      : r.itens.reduce((s, i) => s + i.quantidade * (Number(i.valorUnit) || 0), 0);
    return {
      ...peso,
      volumes: montados || peso.volumes,
      volumesDaConferencia: montados,
      expedicao: exp.numero,
      pedido: pedido?.numero ?? null,
      origem: r.origem,
      pendencias: r.pendencias,
      totalPedido: r.totalPedido,
      conferidas: exp.pecasConferidas,
      pecasExpedicao: exp.pecas,
      valor: Number(valor.toFixed(2)),
      bonificacao: !!pedido?.bonificacao,
      itens: r.itens.map((i) => ({ descricao: i.descricao, cor: i.cor ?? null, quantidade: i.quantidade, grade: i.grade ?? null, valorUnit: Number(i.valorUnit) || 0 })),
    };
  }

  /**
   * Peso líquido/bruto + volumes de uma lista de itens — a MESMA conta do plano
   * de embalagem (`planoDeEmbalagem`), no formato que o popup da NF já lê.
   * Volumes consolidados por embalagem: itens que dividem a mesma caixa não
   * contam um volume cada.
   */
  private async pesoDosItens(empresaId: number, itens: ItemPlano[], preferencia: TipoVolume | null = null) {
    const plano = await carregarPlano(this.prisma, empresaId, itens, preferencia);
    return {
      pesoLiquido: plano.pesoLiquido,
      pesoBruto: plano.pesoBruto,
      volumes: plano.volumes || 1,
      dimensoes: plano.linhas[0]?.dimensoes ?? null,
      pecas: plano.pecas,
      semPeso: plano.pecasSemPeso, // peças sem peso cadastrado (não entraram no cálculo)
      plano,
    };
  }

  // ===================== PLANO DE EMBALAGEM / COTAÇÃO DE FRETE =====================

  /** Plano de itens ainda não salvos (o formulário do orçamento/pedido, ao vivo). */
  async planoDeItens(empresaId: number, itensBrutos: unknown, preferenciaBruta: unknown) {
    const lista = Array.isArray(itensBrutos) ? itensBrutos.slice(0, 300) : [];
    const itens: ItemPlano[] = lista.map((raw) => {
      const i = (raw ?? {}) as Record<string, unknown>;
      const grade = i.grade && typeof i.grade === 'object' ? (i.grade as Record<string, number>) : null;
      return {
        produtoId: Number(i.produtoId) > 0 ? Number(i.produtoId) : null,
        descricao: typeof i.descricao === 'string' ? i.descricao.slice(0, 200) : null,
        quantidade: Number(i.quantidade) || 0,
        grade,
      };
    });
    const preferencia = tipoVolume(preferenciaBruta);
    const plano = await carregarPlano(this.prisma, empresaId, itens, preferencia);
    const alternativa = plano.podeEscolher
      ? await carregarPlano(this.prisma, empresaId, itens, (preferencia ?? 'caixa') === 'caixa' ? 'fardo' : 'caixa')
      : null;
    return { plano, alternativa, falta: oQueFaltaNoPlano(plano) };
  }

  /** Plano + cotação de frete de um pedido salvo, com as transportadoras homologadas. */
  async planoDoPedido(user: AuthUser, pedidoId: number) {
    const c = await cotacaoDoPedido(this.prisma, user.empresaId, pedidoId);
    // Vendedor só enxerga pedido da própria carteira (mesmo critério da lista).
    if (!c || !(await pedidoEhDaCarteira(this.prisma, user, c.pedido))) throw new NotFoundException('Pedido não encontrado.');
    const transportadoras = await this.prisma.transportadora.findMany({
      where: { empresaId: user.empresaId, ativa: true, homologada: true },
      select: { id: true, nome: true, contato: true, email: true, whatsapp: true, telefone: true, municipio: true, uf: true },
      orderBy: { nome: 'asc' },
    });
    // A cotação (CTF) que já foi gerada para este pedido, se houver — a tela usa
    // para não oferecer de novo, a cada edição, o que já foi pedido à transportadora.
    const ctf = await this.prisma.documento.findFirst({
      where: { tipo: 'cotacao_frete', referencia: String(pedidoId) },
      select: { numero: true, geradoEm: true, geradoPor: true },
      orderBy: { id: 'desc' },
    });
    return { ...c, falta: oQueFaltaNoPlano(c.plano), transportadoras, cotacao: ctf };
  }

  /** Em que o pedido vai embalado (caixa | fardo | padrão do produto). */
  async definirPreferencia(user: AuthUser, pedidoId: number, tipo: unknown) {
    const pedido = await this.prisma.pedido.findFirst({
      where: { id: pedidoId, empresaId: user.empresaId },
      select: { id: true, clienteId: true, vendedorId: true, criadoPor: true },
    });
    if (!pedido || !(await pedidoEhDaCarteira(this.prisma, user, pedido))) throw new NotFoundException('Pedido não encontrado.');
    if (tipo != null && tipo !== '' && !tipoVolume(tipo)) throw new BadRequestException('Embalagem inválida: use "caixa" ou "fardo".');
    await this.prisma.pedido.update({ where: { id: pedido.id }, data: { embalagemPreferida: tipoVolume(tipo) } });
    return this.planoDoPedido(user, pedidoId);
  }

  // ===================== POLÍTICA DE EXPEDIÇÃO =====================

  /**
   * A política e o quanto do cadastro já a cumpre. Produto conforme = tem peso
   * (por peça ou por tamanho) E embalagem-padrão com capacidade.
   */
  async politica(empresaId: number) {
    const [embalagens, produtos] = await Promise.all([
      this.findAll(empresaId),
      this.prisma.produto.findMany({
        where: { empresaId },
        select: { id: true, codigo: true, descricao: true, categoria: true, pesoUnitario: true, pesoPorTamanho: true, caixaId: true, pecasPorCaixa: true, fardoId: true, pecasPorFardo: true },
        orderBy: [{ categoria: 'asc' }, { codigo: 'asc' }],
      }),
    ]);
    const emap = new Map(embalagens.map((e) => [e.id, e]));
    const pendentes: Array<{ id: number; codigo: string; descricao: string; categoria: string; falta: string[] }> = [];
    const cat = new Map<string, { categoria: string; total: number; pendentes: number }>();
    for (const p of produtos) {
      const categoria = (p.categoria || 'SEM CATEGORIA').trim().toUpperCase();
      const c = cat.get(categoria) ?? { categoria, total: 0, pendentes: 0 };
      c.total++;
      const falta = conformidadeDoProduto(p, emap);
      if (falta.length) { c.pendentes++; pendentes.push({ id: p.id, codigo: p.codigo, descricao: p.descricao, categoria, falta }); }
      cat.set(categoria, c);
    }
    return {
      embalagens,
      // O teto por volume que a conferência trava na bipagem.
      limites: { caixa: LIMITE_VOLUME.caixa, fardo: LIMITE_VOLUME.fardo },
      regras: regrasDaPolitica(embalagens, { caixa: LIMITE_VOLUME.caixa, fardo: LIMITE_VOLUME.fardo }),
      quandoFaltar: QUANDO_FALTAR_CADASTRO,
      total: produtos.length,
      conformes: produtos.length - pendentes.length,
      pendentes,
      porCategoria: [...cat.values()].sort((a, b) => b.pendentes - a.pendentes || a.categoria.localeCompare(b.categoria)),
    };
  }

  /**
   * Preenche em LOTE o peso e a embalagem-padrão de vários produtos (uma
   * categoria inteira, por exemplo). Por padrão só completa o que está VAZIO —
   * o que alguém já pesou e cadastrou não é pisado por um número de categoria.
   */
  async aplicarPolitica(empresaId: number, dto: Record<string, unknown>) {
    const ids = [...new Set((Array.isArray(dto.produtoIds) ? dto.produtoIds : []).map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))];
    if (!ids.length) throw new BadRequestException('Informe os produtos.');
    if (ids.length > 600) throw new BadRequestException('Muitos produtos de uma vez (máx. 600).');
    const sobrescrever = dto.sobrescrever === true;
    const peso = Number(dto.pesoUnitario);
    const caixaId = Number(dto.caixaId) || 0, pecasPorCaixa = Math.round(Number(dto.pecasPorCaixa) || 0);
    const fardoId = Number(dto.fardoId) || 0, pecasPorFardo = Math.round(Number(dto.pecasPorFardo) || 0);
    const temPeso = Number.isFinite(peso) && peso > 0;
    if (temPeso && peso > 50) throw new BadRequestException('Peso por peça acima de 50 kg — confira a unidade (é em quilos: 180 g = 0,180).');
    if ((caixaId > 0) !== (pecasPorCaixa > 0)) throw new BadRequestException('Caixa: informe a embalagem E quantas peças cabem.');
    if ((fardoId > 0) !== (pecasPorFardo > 0)) throw new BadRequestException('Fardo: informe a embalagem E quantas peças cabem.');
    if (!temPeso && !caixaId && !fardoId) throw new BadRequestException('Nada a aplicar: informe peso, caixa ou fardo.');
    const embs = await this.prisma.embalagem.findMany({ where: { empresaId, ativo: true, id: { in: [caixaId, fardoId].filter((x) => x > 0) } } });
    if (caixaId && !embs.some((e) => e.id === caixaId && e.tipo === 'caixa')) throw new BadRequestException('Caixa não encontrada no cadastro de embalagens.');
    if (fardoId && !embs.some((e) => e.id === fardoId && e.tipo === 'fardo')) throw new BadRequestException('Fardo não encontrado no cadastro de embalagens.');

    const base = { id: { in: ids }, empresaId };
    const ops: Prisma.PrismaPromise<Prisma.BatchPayload>[] = [];
    const rotulos: string[] = [];
    if (temPeso) {
      ops.push(this.prisma.produto.updateMany({
        where: sobrescrever ? base : { ...base, OR: [{ pesoUnitario: null }, { pesoUnitario: { lte: 0 } }] },
        data: { pesoUnitario: new Prisma.Decimal(peso.toFixed(3)) },
      }));
      rotulos.push('peso');
    }
    if (caixaId) {
      ops.push(this.prisma.produto.updateMany({
        where: sobrescrever ? base : { ...base, OR: [{ caixaId: null }, { pecasPorCaixa: null }, { pecasPorCaixa: { lte: 0 } }] },
        data: { caixaId, pecasPorCaixa },
      }));
      rotulos.push('caixa');
    }
    if (fardoId) {
      ops.push(this.prisma.produto.updateMany({
        where: sobrescrever ? base : { ...base, OR: [{ fardoId: null }, { pecasPorFardo: null }, { pecasPorFardo: { lte: 0 } }] },
        data: { fardoId, pecasPorFardo },
      }));
      rotulos.push('fardo');
    }
    const res = await this.prisma.$transaction(ops);
    const alterados: Record<string, number> = {};
    rotulos.forEach((r, i) => { alterados[r] = res[i].count; });
    return { produtos: ids.length, alterados };
  }
}
