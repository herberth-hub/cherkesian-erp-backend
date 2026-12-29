import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { OP, OPStatus, Prioridade, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateOpProgressoDto, UpdateOpStatusDto } from './dto/update-op.dto';
import { CreateOpAvulsaDto } from './dto/create-op-avulsa.dto';
import { CreateOpAvulsaLoteDto } from './dto/create-op-avulsa-lote.dto';
import { proximoSequencial } from '../common/utils/codigo.util';
import { NotificacoesService } from '../notificacoes/notificacoes.service';
import { podeMoverFase, recadoDeBloqueio } from '../common/rbac/setores-op';
import {
  conferirEtiqueta, DadosEtiquetaComposicao, faltamImprimir, LoteMaterialOp, montarZplPar,
  PendenciaEtiqueta, recadoPendencia, rotuloTamanho, textoQrLote, totalFaltante,
} from './etiqueta-composicao';
import { urlRastreio } from '../rastreio/rastreio.util';

type RomLinha = { materialId: number; codigo: string; descricao: string; localizacao?: string | null; quantidade: number; unidade: string; conferido: boolean; conferidoEm?: string; conferidoPor?: string; lotes?: string[] };

// bwip-js gera o código de barras (Code128) do número da OP como PNG base64.
const bwipjs = require('bwip-js') as { toBuffer: (opts: Record<string, unknown>) => Promise<Buffer> };

@Injectable()
export class OpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notificacoes: NotificacoesService,
  ) {}

  async findAll(empresaId: number) {
    const ops = await this.prisma.oP.findMany({
      where: { OR: [{ empresaId }, { pedido: { empresaId } }] },
      include: { pedido: { select: { numero: true, clienteId: true } } },
      orderBy: [{ prioridade: 'asc' }, { id: 'desc' }],
    });
    // Anexa o nome do produto (código · descrição) para exibir na produção sem
    // precisar abrir o pedido de venda.
    const prodIds = [...new Set(ops.map((o) => o.produtoId).filter((x): x is number => x != null))];
    const prods = prodIds.length
      ? await this.prisma.produto.findMany({ where: { id: { in: prodIds } }, select: { id: true, codigo: true, descricao: true } })
      : [];
    const pmap = new Map(prods.map((p) => [p.id, p]));

    // OS já geradas por OP (cada controleFaccao = 1 OS): operação, facção, status, peças.
    const opIds = ops.map((o) => o.id);
    const kits = opIds.length
      ? await this.prisma.kit.findMany({
          where: { empresaId, opId: { in: opIds }, controleFaccao: { not: null } },
          select: { opId: true, controleFaccao: true, operacaoFaccao: true, faccaoNome: true, status: true, pecasTotal: true },
          orderBy: { id: 'asc' },
        })
      : [];
    const osPorOp = new Map<number, Array<{ controle: string; operacao: string | null; faccao: string | null; status: string; pecas: number }>>();
    for (const k of kits) {
      if (k.opId == null || !k.controleFaccao) continue;
      const arr = osPorOp.get(k.opId) ?? [];
      let os = arr.find((x) => x.controle === k.controleFaccao);
      if (!os) { os = { controle: k.controleFaccao, operacao: k.operacaoFaccao, faccao: k.faccaoNome, status: k.status, pecas: 0 }; arr.push(os); }
      os.pecas += k.pecasTotal || 0;
      osPorOp.set(k.opId, arr);
    }

    return ops.map((o) => {
      const p = o.produtoId != null ? pmap.get(o.produtoId) : null;
      return { ...o, produtoCodigo: p?.codigo ?? null, produtoDescricao: p?.descricao ?? null, produtoNome: p ? `${p.codigo} · ${p.descricao}` : null, osGeradas: osPorOp.get(o.id) ?? [] };
    });
  }

  /** Consumo de material do item (usa porTamanho quando há grade; senão qtd × BOM). */
  /**
   * Linha de receita por FAMÍLIA vira o material da cor pedida. Sem cor, só resolve
   * quando a família tem um único material (não há ambiguidade).
   */
  private async resolverBomPorCor(
    receita: Array<{ materialId: number | null; familia: string | null; parte: string | null; quantidade: Prisma.Decimal; porTamanho: unknown }>,
    cor: string | null,
  ): Promise<Array<{ materialId: number; quantidade: Prisma.Decimal; porTamanho: unknown; parte: string | null }>> {
    const norm = (s: string | null | undefined) =>
      String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
    const alvo = norm(cor);
    const out: Array<{ materialId: number; quantidade: Prisma.Decimal; porTamanho: unknown; parte: string | null }> = [];
    for (const b of receita) {
      if (b.materialId) { out.push({ materialId: b.materialId, quantidade: b.quantidade, porTamanho: b.porTamanho, parte: b.parte }); continue; }
      if (!b.familia) continue;
      const cand = await this.prisma.material.findMany({ where: { familia: b.familia }, select: { id: true, cor: true } });
      const m = alvo ? cand.find((x) => norm(x.cor) === alvo) : (cand.length === 1 ? cand[0] : undefined);
      if (m) out.push({ materialId: m.id, quantidade: b.quantidade, porTamanho: b.porTamanho, parte: b.parte });
    }
    return out;
  }

  private consumoDoItem(b: { quantidade: Prisma.Decimal; porTamanho?: unknown }, item: { quantidade: number; grade?: unknown }): Prisma.Decimal {
    const porTam = b.porTamanho as Record<string, number> | null | undefined;
    const grade = item.grade as Record<string, number> | null | undefined;
    if (porTam && grade && typeof grade === 'object') {
      let total = new Prisma.Decimal(0);
      let mediu = false;
      for (const [tam, qtd] of Object.entries(grade)) {
        const q = Number(qtd) || 0;
        if (q <= 0) continue;
        const c = Number(porTam[String(tam).toUpperCase()] ?? porTam[String(tam)] ?? 0);
        // Tamanho que AINDA não tem encaixe medido cai no consumo padrão da
        // receita. Antes ele entrava como ZERO: a OP de um G8 num produto com
        // encaixe só até G4 reservava nada de tecido e o corte descobria na
        // mesa. Pouco material é erro; nenhum material é acidente.
        if (c > 0) { mediu = true; total = total.plus(new Prisma.Decimal(c).mul(q)); }
        else total = total.plus(b.quantidade.mul(q));
      }
      if (mediu && total.greaterThan(0)) return total;
    }
    return b.quantidade.mul(item.quantidade);
  }

  /** Cria uma OP AVULSA (produção sem pedido) — para estoque, amostra, reposição. */
  async criarAvulsa(dto: CreateOpAvulsaDto, empresaId: number, loteAvulso?: string, opts?: { notificar?: boolean }): Promise<OP> {
    const produto = await this.prisma.produto.findFirst({ where: { id: dto.produtoId, empresaId }, select: { id: true, cor: true } });
    if (!produto) throw new NotFoundException('Produto não encontrado nesta empresa.');
    const grade =
      dto.gradeTamanhos && Object.keys(dto.gradeTamanhos).length
        ? Object.fromEntries(
            Object.entries(dto.gradeTamanhos)
              .map(([t, q]) => [t.toUpperCase(), Number(q) || 0] as [string, number])
              .filter(([, q]) => q > 0),
          )
        : null;
    const total = grade ? Object.values(grade).reduce((a, b) => a + Number(b), 0) : Math.floor(Number(dto.quantidade) || 0);
    if (!(total > 0)) throw new BadRequestException('Informe a quantidade (ou a grade de tamanhos) da OP.');

    // Romaneio de materiais (BOM × quantidade) — referência para o corte.
    const receita = await this.prisma.consumo.findMany({ where: { produtoId: produto.id } });
    // Receita por FAMÍLIA precisa da cor para virar material; na OP avulsa usa a cor
    // informada e, se a família só tem um material, ele mesmo.
    const bom = await this.resolverBomPorCor(receita, dto.cor ?? produto.cor ?? null);
    const mats = bom.length ? await this.prisma.material.findMany({ where: { id: { in: bom.map((b) => b.materialId) } } }) : [];
    const item = { quantidade: total, grade };
    const romaneio = bom.flatMap((b) => {
      const m = mats.find((x) => x.id === b.materialId);
      if (!m) return [];
      return [{ materialId: b.materialId, codigo: m.codigo, descricao: m.descricao, localizacao: m.localizacao ?? null, quantidade: Number(this.consumoDoItem(b, item).toFixed(4)), unidade: m.unidade, conferido: false }];
    });

    let filialId = dto.filialId;
    if (filialId) {
      const f = await this.prisma.filial.findFirst({ where: { id: filialId, empresaId }, select: { id: true } });
      if (!f) throw new BadRequestException('Filial não encontrada nesta empresa.');
    } else {
      const matriz = await this.prisma.filial.findFirst({ where: { empresaId }, orderBy: [{ matriz: 'desc' }, { id: 'asc' }], select: { id: true } });
      filialId = matriz?.id;
    }

    const existentes = await this.prisma.oP.findMany({ select: { numero: true } });
    const numero = proximoSequencial('OP', existentes.map((o) => o.numero), { pad: 4, separador: '-' });
    const op = await this.prisma.oP.create({
      data: {
        empresaId,
        numero,
        pedidoId: null,
        filialId: filialId ?? null,
        produtoId: produto.id,
        cor: dto.cor?.trim() || produto.cor || null,
        quantidade: total,
        loteAvulso: loteAvulso ?? null,
        status: 'a_iniciar',
        pilotoLiberado: true,
        progresso: 0,
        gradeTamanhos: (grade ?? undefined) as Prisma.InputJsonValue | undefined,
        romaneioMateriais: romaneio as unknown as Prisma.InputJsonValue,
        // OP avulsa não tem pedido de onde herdar o prazo: ou vem informado, ou
        // fica sem data mesmo (melhor em branco do que uma data inventada).
        entregaPrev: dto.entregaPrev ? new Date(dto.entregaPrev) : null,
        prioridade: dto.prioridade ? (dto.prioridade as Prioridade) : undefined,
        corteObs: dto.obs?.trim() || 'OP avulsa (sem pedido).',
      },
    });
    if (opts?.notificar !== false) {
      await this.notificacoes.criar(empresaId, {
        tipo: 'op_nova',
        areas: ['producao', 'pcp'],
        titulo: `Nova OP avulsa ${op.numero}`,
        mensagem: `OP avulsa (sem pedido) · ${total} peça(s). Iniciar risco/corte.`,
        refTipo: 'op',
        refId: op.id,
      });
    }
    return op;
  }

  /**
   * OP avulsa EM LOTE (multi-produto): cada item vira sua própria OP, todas
   * agrupadas pelo mesmo `loteAvulso`. Pré-valida os itens antes de criar p/
   * evitar lote parcial. Filial/prioridade/obs são compartilhadas.
   */
  async criarAvulsaLote(dto: CreateOpAvulsaLoteDto, empresaId: number): Promise<{ loteAvulso: string; total: number; ops: OP[] }> {
    if (!dto.itens?.length) throw new BadRequestException('Adicione ao menos um produto ao lote.');
    // Pré-validação: produto existe na empresa e tem quantidade/grade.
    for (let i = 0; i < dto.itens.length; i++) {
      const it = dto.itens[i];
      const prod = await this.prisma.produto.findFirst({ where: { id: it.produtoId, empresaId }, select: { id: true } });
      if (!prod) throw new BadRequestException(`Item ${i + 1}: produto não encontrado nesta empresa.`);
      const somaGrade = it.gradeTamanhos ? Object.values(it.gradeTamanhos).reduce((a, b) => a + (Number(b) || 0), 0) : 0;
      const total = somaGrade > 0 ? somaGrade : Math.floor(Number(it.quantidade) || 0);
      if (!(total > 0)) throw new BadRequestException(`Item ${i + 1}: informe a quantidade ou a grade de tamanhos.`);
    }
    const loteAvulso = `LOTA-${Date.now().toString(36).toUpperCase()}`;
    const ops: OP[] = [];
    for (const it of dto.itens) {
      const op = await this.criarAvulsa(
        { produtoId: it.produtoId, quantidade: it.quantidade, gradeTamanhos: it.gradeTamanhos, cor: it.cor, filialId: dto.filialId, prioridade: dto.prioridade, entregaPrev: dto.entregaPrev, obs: dto.obs },
        empresaId,
        loteAvulso,
        { notificar: false }, // uma única notificação-resumo do lote abaixo (evita 1 por OP)
      );
      ops.push(op);
    }
    const totalPecas = ops.reduce((s, o) => s + (Number(o.quantidade) || 0), 0);
    await this.notificacoes.criar(empresaId, {
      tipo: 'op_nova',
      areas: ['producao', 'pcp'],
      titulo: `Novo lote de OPs avulsas (${ops.length})`,
      mensagem: `${ops.length} OP(s) avulsas geradas (${ops.map((o) => o.numero).join(', ')}). Total ${totalPecas} peça(s). Iniciar risco/corte.`,
      refTipo: 'op',
      refId: ops[0]?.id ?? null,
    });
    return { loteAvulso, total: ops.length, ops };
  }

  async findOne(id: number, empresaId: number): Promise<OP> {
    const op = await this.prisma.oP.findUnique({
      where: { id },
      include: { pedido: { select: { empresaId: true } }, lotes: true },
    });
    if (!op || (op.empresaId ?? op.pedido?.empresaId) !== empresaId) {
      throw new NotFoundException(`OP ${id} não encontrada.`);
    }
    return op;
  }

  /** Romaneio de corte da OP: materiais a separar (já baixados do saldo na geração). */
  async romaneio(id: number, empresaId: number) {
    const op = await this.prisma.oP.findUnique({
      where: { id },
      include: { pedido: { select: { empresaId: true, numero: true } } },
    });
    if (!op || (op.empresaId ?? op.pedido?.empresaId) !== empresaId) throw new NotFoundException(`OP ${id} não encontrada.`);
    const produto = op.produtoId ? await this.prisma.produto.findUnique({ where: { id: op.produtoId }, select: { codigo: true, descricao: true } }) : null;
    const itens = ((op.romaneioMateriais as unknown as RomLinha[]) ?? []);
    // Localização do material (vale até para OPs antigas). Prioridade:
    // 1) campo manual do material; 2) endereçamento das unidades em estoque (coluna/andar/caixa).
    const ids = itens.map((i) => i.materialId).filter((x): x is number => x != null);
    if (ids.length) {
      const [locs, unids] = await Promise.all([
        this.prisma.material.findMany({ where: { id: { in: ids } }, select: { id: true, localizacao: true } }),
        this.prisma.unidadeEstoque.findMany({
          where: { materialId: { in: ids }, saidaEm: null },
          select: { materialId: true, coluna: true, andar: true, caixaMaster: true },
        }),
      ]);
      const locMap = new Map(locs.map((m) => [m.id, m.localizacao]));
      const endMap = new Map<number, Set<string>>();
      for (const u of unids) {
        if (u.materialId == null) continue;
        const partes = [u.coluna, u.andar, u.caixaMaster].filter((x) => x != null && x !== '');
        if (!partes.length) continue;
        if (!endMap.has(u.materialId)) endMap.set(u.materialId, new Set());
        endMap.get(u.materialId)!.add(partes.join(' · '));
      }
      for (const i of itens) {
        if (i.materialId == null) continue;
        const manual = locMap.get(i.materialId);
        if (manual) { i.localizacao = manual; continue; }
        const ends = endMap.get(i.materialId);
        i.localizacao = ends && ends.size ? [...ends].slice(0, 3).join(' | ') : null;
      }
    }
    return {
      op: op.numero, pedido: op.pedido?.numero ?? null, quantidade: op.quantidade,
      produto: produto ? `${produto.codigo} · ${produto.descricao}` : null,
      cor: op.cor ?? null,
      itens,
      conferidos: itens.filter((i) => i.conferido).length,
      total: itens.length,
    };
  }

  /** Dupla conferência: estoquista bipa o material/rolo do romaneio. NÃO baixa saldo (já baixado na OP). */
  async conferirMaterial(id: number, codigoRaw: string, empresaId: number, usuario: string) {
    const op = await this.prisma.oP.findUnique({
      where: { id },
      include: { pedido: { select: { empresaId: true } } },
    });
    if (!op || (op.empresaId ?? op.pedido?.empresaId) !== empresaId) throw new NotFoundException(`OP ${id} não encontrada.`);
    const rom = (op.romaneioMateriais as unknown as RomLinha[]) ?? [];
    if (!rom.length) throw new BadRequestException('Esta OP não tem romaneio de materiais.');
    const codigo = (codigoRaw ?? '').trim();
    if (!codigo) throw new BadRequestException('Bipe o material.');

    // Resolve a linha do romaneio: por código do material, por etiqueta de rolo (UN-...) ou por descrição.
    let alvo = rom.find((r) => r.codigo.toLowerCase() === codigo.toLowerCase());
    let loteRolo: string | null = null;
    if (!alvo && /^un-/i.test(codigo)) {
      const un = await this.prisma.unidadeEstoque.findUnique({ where: { codigo } });
      if (un) {
        loteRolo = un.loteFornecedor ?? null;
        alvo = rom.find((r) => (un.materialId != null && r.materialId === un.materialId) || (r.descricao || '').toLowerCase() === (un.descricao || '').toLowerCase());
      }
    }
    if (!alvo) alvo = rom.find((r) => (r.descricao || '').toLowerCase().includes(codigo.toLowerCase()));
    if (!alvo) throw new BadRequestException('Material bipado não faz parte do romaneio desta OP.');

    const ja = alvo.conferido === true;
    alvo.conferido = true;
    alvo.conferidoPor = usuario;
    // Rastreio: acumula o lote do fornecedor do(s) rolo(s) bipado(s).
    if (loteRolo) {
      alvo.lotes = alvo.lotes ?? [];
      if (!alvo.lotes.includes(loteRolo)) alvo.lotes.push(loteRolo);
    }
    await this.prisma.oP.update({ where: { id }, data: { romaneioMateriais: rom as unknown as Prisma.InputJsonValue } });
    const faltam = rom.filter((r) => !r.conferido).length;
    return {
      ok: true, ja, material: alvo.descricao, codigo: alvo.codigo, lote: loteRolo, lotes: alvo.lotes ?? [],
      conferidos: rom.filter((r) => r.conferido).length, total: rom.length, faltam, completo: faltam === 0,
    };
  }

  /** Reserva manual: grava lotes do fornecedor digitados por material (sem baixar saldo). */
  async salvarLotes(id: number, empresaId: number, itens: { codigo?: string; materialId?: number; lote: string }[]) {
    const op = await this.prisma.oP.findUnique({
      where: { id },
      include: { pedido: { select: { empresaId: true } } },
    });
    if (!op || (op.empresaId ?? op.pedido?.empresaId) !== empresaId) throw new NotFoundException(`OP ${id} não encontrada.`);
    const rom = (op.romaneioMateriais as unknown as RomLinha[]) ?? [];
    if (!rom.length) throw new BadRequestException('Esta OP não tem romaneio de materiais.');
    let gravados = 0;
    for (const it of itens ?? []) {
      const lote = (it.lote ?? '').trim();
      if (!lote) continue;
      const linha = rom.find((r) => (it.materialId != null && r.materialId === it.materialId) || (it.codigo && r.codigo.toLowerCase() === it.codigo.toLowerCase()));
      if (!linha) continue;
      linha.lotes = linha.lotes ?? [];
      if (!linha.lotes.includes(lote)) { linha.lotes.push(lote); gravados++; }
    }
    await this.prisma.oP.update({ where: { id }, data: { romaneioMateriais: rom as unknown as Prisma.InputJsonValue } });
    return { ok: true, gravados };
  }

  async updateStatus(id: number, dto: UpdateOpStatusDto, empresaId: number, usuarioId?: number): Promise<OP> {
    const atual = await this.findOne(id, empresaId);
    // É daqui que sai o arrasto do kanban. A trava olha a etapa de ONDE a OP
    // está saindo: puxar para a sua coluna uma OP que ainda está em outro setor
    // é exatamente o que a trava existe para impedir.
    await this.exigirSetor(usuarioId, atual.setorAtual);
    const data: Record<string, unknown> = {
      status: dto.status,
      setorAtual: dto.setorAtual,
      responsavel: dto.responsavel,
    };
    // Ajustes automáticos de acordo com o status
    if (dto.status === 'em_producao' || dto.status === 'em_corte') {
      const op = await this.prisma.oP.findUnique({ where: { id }, select: { inicio: true } });
      if (op && !op.inicio) data.inicio = new Date();
    }
    if (dto.status === 'concluido') {
      data.progresso = 100;
    }
    // Forçar o setor pela tela de ajuste move a OP INTEIRA para lá — é o que a
    // pessoa quer dizer ao escolher um setor na mão. Sem isso o mapa por tamanho
    // ficava apontando a fase antiga e o avanço por tamanho não achava peça.
    const faseForcada = this.faseConhecida(dto.setorAtual);
    if (faseForcada) {
      const op = await this.prisma.oP.findUnique({ where: { id } });
      if (op) data.gradeFases = (this.mapaNumaFase(op, faseForcada) ?? {}) as Prisma.InputJsonValue;
    }
    if (dto.status === 'concluido') data.gradeFases = {} as Prisma.InputJsonValue;
    const atualizada = await this.prisma.oP.update({ where: { id }, data });
    // Ao concluir a última OP do pedido, avança o pedido para EXPEDIÇÃO (libera a NF).
    if (dto.status === 'concluido' && atualizada.pedidoId) {
      const irmas = await this.prisma.oP.findMany({ where: { pedidoId: atualizada.pedidoId }, select: { status: true } });
      if (irmas.length && irmas.every((o) => o.status === 'concluido')) {
        const ped = await this.prisma.pedido.findUnique({ where: { id: atualizada.pedidoId }, select: { etapa: true } });
        if (ped && !['expedicao', 'faturado', 'concluido'].includes(ped.etapa)) {
          await this.prisma.pedido.update({ where: { id: atualizada.pedidoId }, data: { etapa: 'expedicao', status: 'Expedição' } }).catch(() => undefined);
        }
      }
    }
    return atualizada;
  }

  /** Define a grade de tamanhos da OP, ex.: {"P":10,"M":20,"G":8}. {} limpa. */
  /**
   * Muda o VENCIMENTO da OP (quando a produção tem de estar pronta).
   *
   * Normalmente ele vem do prazo combinado no pedido, mas a data muda na vida
   * real — cliente antecipa, cliente adia, OP avulsa nasce sem pedido. Sem um
   * jeito de corrigir, a única saída era deixar o radar de atraso mentindo.
   * Data vazia LIMPA o vencimento (é diferente de não mexer).
   */
  async definirEntrega(id: number, data: string | null | undefined, empresaId: number, usuario?: string): Promise<OP> {
    const op = await this.findOne(id, empresaId);
    const txt = (data ?? '').trim();
    let nova: Date | null = null;
    if (txt) {
      nova = new Date(txt.length <= 10 ? `${txt}T12:00:00` : txt);
      if (Number.isNaN(nova.getTime())) throw new BadRequestException(`Data inválida: "${data}".`);
    }
    const antes = op.entregaPrev ? new Date(op.entregaPrev).toLocaleDateString('pt-BR') : 'sem data';
    const depois = nova ? nova.toLocaleDateString('pt-BR') : 'sem data';
    const atualizada = await this.prisma.oP.update({ where: { id }, data: { entregaPrev: nova } });
    await this.prisma.log.create({
      data: { usuario: usuario ?? 'sistema', acao: 'Vencimento da OP alterado', entidade: 'OP', entidadeId: op.numero,
        detalhe: `De ${antes} para ${depois}.` },
    }).catch(() => undefined);
    return atualizada;
  }

  async updateGrade(id: number, grade: Record<string, unknown>, empresaId: number): Promise<OP> {
    const op = await this.findOne(id, empresaId);
    const limpa: Record<string, number> = {};
    let total = 0;
    for (const [tamanho, qtd] of Object.entries(grade ?? {})) {
      const t = String(tamanho).trim().toUpperCase();
      const n = Number(qtd);
      if (!t || t.length > 6) throw new BadRequestException(`Tamanho inválido: "${tamanho}".`);
      if (!Number.isInteger(n) || n < 0) {
        throw new BadRequestException(`Quantidade inválida para ${t}: "${qtd}".`);
      }
      if (n > 0) { limpa[t] = n; total += n; }
    }
    if (total > 0 && total !== op.quantidade) {
      throw new BadRequestException(
        `A grade soma ${total} peças, mas a OP tem ${op.quantidade}. Ajuste as quantidades.`,
      );
    }
    // Mexeu na grade, o mapa por tamanho envelheceu: zera para ser refeito na
    // próxima leitura, a partir da grade nova.
    return this.prisma.oP.update({
      where: { id },
      data: { gradeTamanhos: total > 0 ? limpa : undefined, ...(total > 0 ? { gradeFases: Prisma.DbNull } : {}) },
    });
  }

  /**
   * Confirmação de corte pelo setor: registra a quantidade REALMENTE cortada por
   * tamanho. Permite corte parcial (menos que o planejado) quando o tecido acaba.
   */
  async registrarCorte(
    id: number,
    grade: Record<string, unknown>,
    obs: string | undefined,
    empresaId: number,
    usuarioId?: number,
    lotes?: Array<{ materialId?: unknown; movimentoId?: unknown }>,
  ): Promise<OP> {
    // Apontar corte é do CORTE, sempre — independente de onde a OP esteja.
    await this.exigirSetor(usuarioId, 'Corte');
    const op = await this.findOne(id, empresaId);
    const limpa: Record<string, number> = {};
    let total = 0;
    for (const [tamanho, qtd] of Object.entries(grade ?? {})) {
      const t = String(tamanho).trim().toUpperCase();
      const n = Number(qtd);
      if (!t || t.length > 6) throw new BadRequestException(`Tamanho inválido: "${tamanho}".`);
      if (!Number.isInteger(n) || n < 0) throw new BadRequestException(`Quantidade inválida para ${t}: "${qtd}".`);
      if (n > 0) { limpa[t] = n; total += n; }
    }
    if (total <= 0) throw new BadRequestException('Informe a quantidade cortada (ao menos 1 peça).');
    // Cortar MAIS que o planejado é normal em tecido tubular: o encaixe rende peça
    // a mais. Antes isso era barrado e o cortador tinha de mentir a quantidade — a
    // peça existia no chão de fábrica e não existia no sistema. Agora entra, e o
    // excedente (o que passa do planejado em cada tamanho) vai para ESTOQUE LIVRE
    // na conclusão, sem ser reservado ao pedido, porque não foi ele que pediu.
    // O teto de 3x é só contra erro de digitação (260 no lugar de 26).
    const teto = Math.max(op.quantidade * 3, op.quantidade + 50);
    if (total > teto) {
      throw new BadRequestException(`Cortado (${total}) muito acima do planejado (${op.quantidade}). Confira a quantidade.`);
    }
    // Não dá para "descortar" peça que já virou etiqueta: ela existe no chão de
    // fábrica. O corte é cumulativo — quem registra de novo informa o TOTAL.
    const jaConcluido = (op.gradeConcluida as Record<string, number> | null) ?? {};
    for (const [t, n] of Object.entries(jaConcluido)) {
      const agora = Number(limpa[t] ?? 0);
      if (agora < Number(n)) {
        throw new BadRequestException(
          `${t}: já há ${n} peça(s) etiquetada(s) desta OP — o corte não pode ser menor que isso. Informe o TOTAL cortado (o campo já vem com o que estava registrado).`,
        );
      }
    }
    const planejada = (op.gradeTamanhos as Record<string, number> | null) ?? {};
    const excedente: Record<string, number> = {};
    for (const [t, n] of Object.entries(limpa)) {
      const sobra = n - Number(planejada[t] ?? 0);
      if (sobra > 0) excedente[t] = sobra;
    }
    const totalExcedente = Object.values(excedente).reduce((s, n) => s + n, 0);
    const parcial = total < op.quantidade;
    // O corte redefine QUANTAS peças existem. O mapa de fases tem de ser refeito
    // junto, senão fica apontando a grade planejada numa fase antiga e o avanço
    // por tamanho não acha peça nenhuma.
    const fasesPosCorte = this.mapaNumaFase({ ...op, gradeCortada: limpa } as OP, 'Separação 1');
    // De qual entrada do estoque saiu cada tecido — vai para a etiqueta de lote.
    const lotesCorte = await this.resolverLotes(op, lotes, empresaId);
    const op2 = await this.prisma.oP.update({
      where: { id },
      data: {
        gradeCortada: limpa as Prisma.InputJsonValue,
        quantidadeCortada: total,
        corteParcial: parcial,
        corteObs: obs?.trim() || null,
        ...(lotesCorte.length ? { lotesMateriais: lotesCorte as unknown as Prisma.InputJsonValue } : {}),
        status: 'em_producao',
        setorAtual: parcial ? 'Separação 1 · corte parcial' : 'Separação 1',
        progresso: op.progresso < 30 ? 30 : op.progresso,
        gradeFases: (fasesPosCorte ?? {}) as Prisma.InputJsonValue,
      },
    });
    // A OBRIGAÇÃO DA ETIQUETA DE COMPOSIÇÃO NASCE AQUI.
    //
    // É neste ponto, e não antes, que se sabe quantas peças existem de verdade
    // em cada tamanho. A etiqueta é costurada na peça durante a costura, então
    // ela precisa estar impressa entre o corte e a costura — e quem imprime é
    // o PCP, que não fica sabendo do corte se ninguém avisar.
    await this.sincronizarEtiquetas(id, empresaId, limpa);
    // O aviso é aviso: se ele falhar, o corte apontado continua valendo. O
    // cortador não pode perder o apontamento porque o mural de notificações
    // estava fora do ar.
    try {
      await this.notificacoes.criar(empresaId, {
        tipo: 'etiqueta_composicao',
        areas: ['pcp', 'producao'],
        titulo: `Imprimir etiquetas de composição · ${op.numero}`,
        mensagem:
          `Corte apontado: ${total} peça(s). Imprima ${total} etiqueta(s) de composição ` +
          `(${Object.entries(limpa).map(([t, n]) => `${rotuloTamanho(t)}: ${n}`).join(', ')}) ` +
          'antes das peças irem para a costura.',
        refTipo: 'op',
        refId: op.id,
      });
    } catch { /* segue o corte */ }

    return { ...op2, excedente, totalExcedente } as OP & { excedente: Record<string, number>; totalExcedente: number };
  }

  /**
   * Acerta as linhas de etiqueta desta OP contra o corte apontado.
   *
   * O apontamento de corte é CUMULATIVO e total (quem reaponta informa o total
   * cortado), então `devidas` é sobrescrito, nunca somado — senão reapontar o
   * corte dobraria a dívida de etiquetas.
   *
   * O que já foi impresso NUNCA é apagado: é o rastro de quem imprimiu e
   * quando. Tamanho que sumiu do corte fica com `devidas: 0` em vez de ser
   * removido, pelo mesmo motivo.
   *
   * Duas idas ao banco no caso comum (ler + criar), porque o Neon derruba
   * transação longa.
   */
  private async sincronizarEtiquetas(opId: number, empresaId: number, cortada: Record<string, number>) {
    const atuais = await this.prisma.etiquetaComposicao.findMany({ where: { opId } });
    const porTamanho = new Map(atuais.map((e) => [e.tamanho, e]));

    const novas = Object.entries(cortada)
      .filter(([t]) => !porTamanho.has(t))
      .map(([tamanho, devidas]) => ({ empresaId, opId, tamanho, devidas }));
    if (novas.length) await this.prisma.etiquetaComposicao.createMany({ data: novas, skipDuplicates: true });

    for (const e of atuais) {
      const devidas = Number(cortada[e.tamanho] ?? 0);
      if (devidas === e.devidas) continue;
      await this.prisma.etiquetaComposicao.update({ where: { id: e.id }, data: { devidas } });
    }
  }

  /**
   * A trava: nenhuma peça vira etiqueta de estoque sem a etiqueta de
   * composição impressa.
   *
   * OP SEM NENHUMA LINHA passa direto. São as ordens cujo corte foi apontado
   * antes desta obrigação existir — havia 72 em produção no dia em que isto
   * foi escrito. Cobrar delas uma dívida que ninguém chegou a contrair pararia
   * a fábrica inteira num deploy.
   */
  private async exigirEtiquetasImpressas(opId: number, numero: string, concluido: Record<string, number>) {
    const linhas = await this.prisma.etiquetaComposicao.findMany({ where: { opId } });
    if (!linhas.length) return;
    const impressas = new Map(linhas.map((l) => [l.tamanho, l.impressas]));
    const estouro: PendenciaEtiqueta[] = [];
    for (const [t, n] of Object.entries(concluido)) {
      const tem = Number(impressas.get(t) ?? 0);
      if (Number(n) > tem) estouro.push({ tamanho: t, devidas: Number(n), impressas: tem });
    }
    if (estouro.length) throw new BadRequestException(recadoPendencia(numero, estouro));
  }

  /**
   * A FILA DO PCP: toda OP que deve etiqueta de composição.
   *
   * É a tela que a Thaís abre de manhã. Ordena pela OP mais antiga primeiro —
   * é a que está mais perto da costura e, portanto, a mais urgente.
   */
  async pendenciasDeEtiqueta(empresaId: number) {
    const linhas = await this.prisma.etiquetaComposicao.findMany({
      where: { empresaId },
      include: { op: { select: { id: true, numero: true, status: true, setorAtual: true, produtoId: true, cor: true } } },
      orderBy: [{ opId: 'asc' }, { tamanho: 'asc' }],
    });
    const porOp = new Map<number, { id: number; op: string; status: string; setor: string | null; cor: string | null; produtoId: number | null; linhas: PendenciaEtiqueta[] }>();
    for (const l of linhas) {
      if (!l.op || l.op.status === 'cancelado' || l.op.status === 'concluido') continue;
      const atual = porOp.get(l.opId) ?? {
        id: l.opId, op: l.op.numero, status: String(l.op.status),
        setor: l.op.setorAtual, cor: l.op.cor, produtoId: l.op.produtoId, linhas: [],
      };
      atual.linhas.push({ tamanho: l.tamanho, devidas: l.devidas, impressas: l.impressas });
      porOp.set(l.opId, atual);
    }
    const produtoIds = [...new Set([...porOp.values()].map((x) => x.produtoId).filter((x): x is number => !!x))];
    const produtos = produtoIds.length
      ? await this.prisma.produto.findMany({ where: { id: { in: produtoIds } }, select: { id: true, codigo: true, descricao: true, composicao: true } })
      : [];
    const pMap = new Map(produtos.map((p) => [p.id, p]));

    return [...porOp.values()]
      .map((x) => {
        const prod = x.produtoId ? pMap.get(x.produtoId) : null;
        return {
          ...x,
          produto: prod ? { codigo: prod.codigo, descricao: prod.descricao, composicao: prod.composicao } : null,
          faltam: faltamImprimir(x.linhas),
          totalFaltante: totalFaltante(x.linhas),
        };
      })
      .filter((x) => x.totalFaltante > 0)
      .sort((a, b) => a.id - b.id);
  }

  /**
   * A etiqueta pronta para a impressora: um ZPL por tamanho.
   *
   * Um ZPL por tamanho, e não um só para a OP inteira, porque o tamanho está
   * IMPRESSO na etiqueta — não existe "etiqueta da OP", existe etiqueta do M,
   * etiqueta do G. Cada uma é um trabalho de impressão com a sua quantidade.
   */
  // ===================== LOTE DA MATÉRIA-PRIMA =====================

  /** Os tecidos do romaneio da OP (os que têm lote a rastrear), do mais consumido ao menos. */
  private async tecidosDoRomaneio(op: { romaneioMateriais: Prisma.JsonValue }, empresaId: number) {
    const rom = Array.isArray(op.romaneioMateriais)
      ? (op.romaneioMateriais as Array<{ materialId?: number; quantidade?: number }>)
      : [];
    const ids = [...new Set(rom.map((x) => Number(x.materialId)).filter((n) => n > 0))];
    if (!ids.length) return [];
    const mats = await this.prisma.material.findMany({
      where: { id: { in: ids }, empresaId },
      select: { id: true, codigo: true, descricao: true, categoria: true },
    });
    const qtd = (mid: number) => rom.filter((x) => Number(x.materialId) === mid).reduce((s, x) => s + Number(x.quantidade ?? 0), 0);
    return mats
      .filter((m) => /tecido|malha|tela|helanca|moletom|brim|sarja/i.test(m.categoria ?? '') || /^MP-(TEC|MAL)-/.test(m.codigo))
      .map((m) => ({ ...m, qtdRomaneio: qtd(m.id) }))
      .sort((a, b) => b.qtdRomaneio - a.qtdRomaneio);
  }

  private lotesGravados(op: { lotesMateriais?: Prisma.JsonValue | null }): LoteMaterialOp[] {
    return Array.isArray(op.lotesMateriais) ? (op.lotesMateriais as unknown as LoteMaterialOp[]) : [];
  }

  /**
   * Completa cada lote com o LOTE DO TECIDO que veio na NF do fornecedor (campo
   * "Lote" do item da nota de entrada). Lido na hora da impressão: a NF pode
   * ganhar o lote depois do corte (foi o caso da NF 139104 da Magic).
   */
  private async comLoteDaNota(lotes: LoteMaterialOp[], empresaId: number): Promise<LoteMaterialOp[]> {
    const numeroNf = (doc: string | null | undefined) => /^NF (.+)$/.exec(doc ?? '')?.[1] ?? null;
    const faltam = lotes.filter((l) => !l.lote && numeroNf(l.documento));
    if (!faltam.length) return lotes;
    const itens = await this.prisma.notaEntradaItem.findMany({
      where: {
        materialId: { in: [...new Set(faltam.map((l) => l.materialId))] },
        lote: { not: null },
        nota: { empresaId, numero: { in: [...new Set(faltam.map((l) => numeroNf(l.documento) as string))] } },
      },
      select: { materialId: true, lote: true, nota: { select: { numero: true } } },
    });
    return lotes.map((l) => {
      if (l.lote) return l;
      const it = itens.find((i) => i.materialId === l.materialId && i.nota.numero === numeroNf(l.documento));
      return it?.lote ? { ...l, lote: it.lote } : l;
    });
  }

  /** Fornecedor de cada entrada que veio de nota ("NF 139104" → a nota de entrada com aquele tecido). */
  private async fornecedoresDasEntradas(
    entradas: Array<{ id: number; materialId: number; documento: string | null }>,
    empresaId: number,
  ): Promise<Map<number, string>> {
    const m = new Map<number, string>();
    const numeroNf = (doc: string | null) => /^NF (.+)$/.exec(doc ?? '')?.[1] ?? null;
    const nums = [...new Set(entradas.map((e) => numeroNf(e.documento)).filter((x): x is string => !!x))];
    if (!nums.length) return m;
    const notas = await this.prisma.notaEntrada.findMany({
      where: { empresaId, numero: { in: nums } },
      select: { numero: true, nomeEmitente: true, fornecedor: { select: { nome: true, nomeFantasia: true } }, itens: { select: { materialId: true } } },
    });
    for (const e of entradas) {
      const n = numeroNf(e.documento);
      if (!n) continue;
      const nota = notas.find((x) => x.numero === n && x.itens.some((i) => i.materialId === e.materialId)) ?? notas.find((x) => x.numero === n);
      const nome = nota?.fornecedor?.nomeFantasia || nota?.fornecedor?.nome || nota?.nomeEmitente;
      if (nome) m.set(e.id, nome);
    }
    return m;
  }

  /**
   * Monta o retrato dos lotes da OP. Ordem de decisão, por tecido: o que o
   * cortador indicou agora → o que já estava gravado → a ÚNICA entrada do tecido
   * (sem escolha, não há o que perguntar). Com mais de uma entrada e nada
   * indicado, fica sem lote — escolher "a mais antiga" seria palpite, e palpite
   * não serve para rastreio.
   */
  private async resolverLotes(
    op: { romaneioMateriais: Prisma.JsonValue; lotesMateriais?: Prisma.JsonValue | null },
    informados: Array<{ materialId?: unknown; movimentoId?: unknown }> | undefined,
    empresaId: number,
  ): Promise<LoteMaterialOp[]> {
    const atuais = this.lotesGravados(op);
    const tecidos = await this.tecidosDoRomaneio(op, empresaId);
    if (!tecidos.length) return atuais;
    const pedidos = new Map<number, number>();
    for (const x of informados ?? []) {
      const mid = Number(x?.materialId);
      const mv = Number(x?.movimentoId);
      if (mid > 0 && mv > 0) pedidos.set(mid, mv);
    }
    const entradas = await this.prisma.movimentoMaterial.findMany({
      where: { empresaId, materialId: { in: tecidos.map((t) => t.id) }, tipo: 'entrada' },
      orderBy: { criadoEm: 'desc' },
    });
    for (const [mid, mv] of pedidos) {
      if (!entradas.some((e) => e.id === mv && e.materialId === mid)) {
        throw new BadRequestException(`O lote informado (#${mv}) não é uma entrada de estoque deste tecido.`);
      }
    }
    const forn = await this.fornecedoresDasEntradas(entradas, empresaId);
    const saida: LoteMaterialOp[] = [];
    for (const t of tecidos) {
      const doMat = entradas.filter((e) => e.materialId === t.id);
      const gravado = atuais.find((l) => l.materialId === t.id);
      const mv = pedidos.get(t.id) ?? gravado?.movimentoId ?? (doMat.length === 1 ? doMat[0].id : undefined);
      if (!mv) continue;
      if (gravado && gravado.movimentoId === mv) { saida.push(gravado); continue; }
      const e = doMat.find((x) => x.id === mv);
      if (!e) continue;
      saida.push({
        materialId: t.id, codigo: t.codigo, descricao: t.descricao, movimentoId: e.id,
        documento: e.documento || `Entrada #${e.id}`, fornecedor: forn.get(e.id) ?? null,
        data: e.criadoEm.toISOString().slice(0, 10),
      });
    }
    return saida;
  }

  /** As entradas (lotes) de cada tecido da OP, para o cortador indicar de qual saiu. */
  async lotesMateriaisOpcoes(id: number, empresaId: number) {
    const op = await this.findOne(id, empresaId);
    const tecidos = await this.tecidosDoRomaneio(op, empresaId);
    const atuais = this.lotesGravados(op);
    const entradas = tecidos.length
      ? await this.prisma.movimentoMaterial.findMany({
        where: { empresaId, materialId: { in: tecidos.map((t) => t.id) }, tipo: 'entrada' },
        orderBy: { criadoEm: 'desc' },
        take: 300,
      })
      : [];
    const forn = await this.fornecedoresDasEntradas(entradas, empresaId);
    return {
      op: op.numero,
      tecidos: tecidos.map((t) => {
        const opcoes = entradas.filter((e) => e.materialId === t.id).slice(0, 20).map((e) => ({
          movimentoId: e.id,
          documento: e.documento || `Entrada #${e.id}`,
          data: e.criadoEm.toISOString().slice(0, 10),
          quantidade: Number(e.quantidade),
          unidade: e.unidade,
          fornecedor: forn.get(e.id) ?? null,
        }));
        const gravado = atuais.find((l) => l.materialId === t.id) ?? null;
        return {
          materialId: t.id, codigo: t.codigo, descricao: t.descricao,
          opcoes,
          gravado,
          sugerido: gravado?.movimentoId ?? (opcoes.length === 1 ? opcoes[0].movimentoId : null),
        };
      }),
    };
  }

  /** Grava (ou corrige) o lote de cada tecido da OP fora do apontamento do corte. */
  async definirLotesMateriais(id: number, lotes: Array<{ materialId?: unknown; movimentoId?: unknown }>, empresaId: number) {
    const op = await this.findOne(id, empresaId);
    const resolvidos = await this.resolverLotes(op, lotes, empresaId);
    await this.prisma.oP.update({ where: { id }, data: { lotesMateriais: resolvidos as unknown as Prisma.InputJsonValue } });
    const tecidos = await this.tecidosDoRomaneio(op, empresaId);
    return {
      op: op.numero,
      lotes: resolvidos,
      semLote: tecidos.filter((t) => !resolvidos.some((l) => l.materialId === t.id)).map((t) => t.codigo),
    };
  }

  async etiquetaComposicao(id: number, empresaId: number) {
    const op = await this.prisma.oP.findUnique({
      where: { id },
      include: {
        pedido: { select: { empresaId: true, filialId: true } },
        filial: true,
      },
    });
    if (!op || (op.empresaId ?? op.pedido?.empresaId) !== empresaId) throw new NotFoundException(`OP ${id} não encontrada.`);

    // A filial da OP é quem fabrica; sem ela, a do pedido; sem nenhuma, a matriz.
    const filial = op.filial
      ?? (op.pedido?.filialId ? await this.prisma.filial.findUnique({ where: { id: op.pedido.filialId } }) : null)
      ?? await this.prisma.filial.findFirst({ where: { empresaId, matriz: true } })
      ?? await this.prisma.filial.findFirst({ where: { empresaId } });

    const produto = op.produtoId
      ? await this.prisma.produto.findUnique({ where: { id: op.produtoId }, select: { codigo: true, descricao: true, composicao: true } })
      : null;

    // SÍMBOLOS DE LAVAGEM: vêm do TECIDO que foi para o corte desta OP (romaneio —
    // inclusive o emergencial), não do produto. Com mais de um tecido (malha +
    // gola), vale o que tem os símbolos cadastrados e, entre esses, o de maior consumo.
    const romaneio = Array.isArray(op.romaneioMateriais)
      ? (op.romaneioMateriais as Array<{ materialId?: number; quantidade?: number }>)
      : [];
    const idsRom = romaneio.map((x) => Number(x.materialId)).filter((n) => n > 0);
    const matsRom = idsRom.length
      ? await this.prisma.material.findMany({ where: { id: { in: idsRom }, empresaId }, select: { id: true, codigo: true, descricao: true, categoria: true, conservacao: true } })
      : [];
    const qtdNoRomaneio = (mid: number) => Number(romaneio.find((x) => Number(x.materialId) === mid)?.quantidade ?? 0);
    const tecidoDaOp = matsRom
      .filter((m) => /tecido|malha|tela|helanca|moletom|brim|sarja/i.test(m.categoria ?? '') || /^MP-(TEC|MAL)-/.test(m.codigo))
      .sort((a, b) => (b.conservacao ? 1 : 0) - (a.conservacao ? 1 : 0) || qtdNoRomaneio(b.id) - qtdNoRomaneio(a.id))[0] ?? null;
    const conservacao = tecidoDaOp
      ? { materialId: tecidoDaOp.id, codigo: tecidoDaOp.codigo, descricao: tecidoDaOp.descricao, codigos: tecidoDaOp.conservacao ?? null }
      : null;
    const probConservacao = conservacao?.codigos
      ? []
      : [conservacao
        ? `os símbolos de lavagem do tecido ${conservacao.codigo} não estão cadastrados (ficha do tecido em Materiais) — a etiqueta sairia sem as instruções de conservação`
        : 'a OP não tem tecido no romaneio — sem ele não há de onde tirar os símbolos de lavagem'];

    // O lote de cada tecido, gravado no corte — vai na etiqueta de LOTE (o par).
    const lotesOp = await this.comLoteDaNota(this.lotesGravados(op), empresaId);
    const probLote = idsRom.length && !lotesOp.length
      ? ['o lote da matéria-prima não foi informado no corte — a etiqueta de lote sai sem ele (informe em "Lote do tecido")']
      : [];

    const linhas = await this.prisma.etiquetaComposicao.findMany({ where: { opId: id }, orderBy: { tamanho: 'asc' } });
    const agora = new Date();
    const fabricante = {
      nome: filial?.nomeFantasia || filial?.nome || '',
      cnpj: filial?.cnpj ?? null,
      telefone: filial?.telefone ?? null,
      site: null as string | null,
    };

    const saida = await Promise.all(linhas.map(async (l) => {
      const faltam = Math.max(0, l.devidas - l.impressas);
      // O QR abre a página pública da peça (foto + dados, imprimível) — texto
      // puro no QR virava pesquisa no Google.
      const url = urlRastreio(op.id, l.tamanho);
      const dados: DadosEtiquetaComposicao = {
        fabricante,
        op: op.numero,
        codigoProduto: produto?.codigo ?? null,
        descricaoProduto: produto?.descricao ?? null,
        composicao: produto?.composicao ?? null,
        tamanho: l.tamanho,
        // Já impresso tudo? O ZPL vem com a grade cheia, para reimpressão de
        // etiqueta rasgada — mas a quantidade sugerida é o que falta.
        quantidade: faltam > 0 ? faltam : l.devidas,
        data: agora,
      };
      return {
        tamanho: l.tamanho,
        rotulo: rotuloTamanho(l.tamanho),
        devidas: l.devidas,
        impressas: l.impressas,
        faltam,
        impressaEm: l.impressaEm,
        impressaPor: l.impressaPor,
        problemas: [...conferirEtiqueta(dados), ...probConservacao, ...probLote],
        // O PAR por peça: composição + lote, intercalados.
        zpl: montarZplPar(dados, lotesOp, url),
        url,
        // Mesmo QR do ZPL, em imagem: a impressão pelo navegador (celular,
        // A4 ou Zebra via AirPrint) sai com a mesma rastreabilidade.
        qr: 'data:image/png;base64,' + (await bwipjs.toBuffer({ bcid: 'qrcode', text: textoQrLote(dados, lotesOp, url), scale: 4, padding: 0 })).toString('base64'),
      };
    }));

    return {
      op: op.numero,
      opId: op.id,
      cor: op.cor,
      produto,
      fabricante,
      conservacao,
      lotes: lotesOp,
      linhas: saida,
      totalFaltante: totalFaltante(linhas.map((l) => ({ tamanho: l.tamanho, devidas: l.devidas, impressas: l.impressas }))),
    };
  }

  /**
   * Marca o que foi impresso. Quem imprime confirma a quantidade — a
   * impressora não avisa ninguém quando come uma etiqueta.
   */
  async registrarImpressaoEtiquetas(
    id: number,
    grade: Record<string, unknown>,
    empresaId: number,
    usuario: string,
  ) {
    const op = await this.findOne(id, empresaId);
    const linhas = await this.prisma.etiquetaComposicao.findMany({ where: { opId: id } });
    if (!linhas.length) throw new BadRequestException(`A ${op.numero} não tem etiqueta de composição a imprimir — aponte o corte primeiro.`);
    const porTamanho = new Map(linhas.map((l) => [l.tamanho, l]));

    const aGravar: Array<{ id: number; impressas: number }> = [];
    for (const [tamanhoRaw, qtd] of Object.entries(grade ?? {})) {
      const t = String(tamanhoRaw).trim().toUpperCase();
      const chave = porTamanho.has(t) ? t : (porTamanho.has('') && !t ? '' : t);
      const linha = porTamanho.get(chave);
      const n = Number(qtd);
      if (!linha) throw new BadRequestException(`${rotuloTamanho(t)} não faz parte do corte desta OP.`);
      if (!Number.isInteger(n) || n < 0) throw new BadRequestException(`Quantidade inválida para ${rotuloTamanho(t)}: "${qtd}".`);
      if (n === 0) continue;
      aGravar.push({ id: linha.id, impressas: linha.impressas + n });
    }
    if (!aGravar.length) throw new BadRequestException('Informe ao menos 1 etiqueta impressa.');

    const agora = new Date();
    for (const g of aGravar) {
      await this.prisma.etiquetaComposicao.update({
        where: { id: g.id },
        data: { impressas: g.impressas, impressaEm: agora, impressaPor: usuario.slice(0, 60) },
      });
    }
    const depois = await this.prisma.etiquetaComposicao.findMany({ where: { opId: id } });
    const pend = depois.map((l) => ({ tamanho: l.tamanho, devidas: l.devidas, impressas: l.impressas }));
    return { op: op.numero, faltam: faltamImprimir(pend), totalFaltante: totalFaltante(pend) };
  }

  /**
   * CONCLUSÃO PARCIAL: fecha só o que ficou pronto, acumulando por tamanho.
   * A OP só vira "Finalizada" quando o concluído alcança o CORTADO (não o
   * planejado — se o corte foi parcial, não há o que esperar das peças que nunca
   * foram cortadas). Enquanto falta, ela fica na fase em que está.
   */
  async concluirParcial(
    id: number,
    grade: Record<string, unknown>,
    empresaId: number,
    // BAIXA SEM ETIQUETA: fecha a ordem sem criar peça no estoque. É para OP que
    // ficou aberta no sistema depois da peça JÁ ter sido entregue — etiquetar
    // agora duplicaria o estoque. Exige motivo porque não há etiqueta nenhuma
    // depois para provar o que foi feito: o motivo é o único rastro.
    // `simular`: roda TODAS as conferências e devolve sem gravar. A tela chama
    // assim ANTES de criar as etiquetas das peças — senão uma recusa daqui
    // (ex.: etiqueta de composição não impressa) chegava depois de as peças já
    // existirem no estoque e na expedição, e a OP ficava parada na fase.
    baixa?: { semEtiqueta?: boolean; motivo?: string; usuario?: string; ip?: string; usuarioId?: number; simular?: boolean },
  ) {
    const op = await this.findOne(id, empresaId);
    // Fechar peça é entregar o que está na mão: vale a etapa em que a OP está.
    await this.exigirSetor(baixa?.usuarioId, op.setorAtual);
    const semEtiqueta = baixa?.semEtiqueta === true;
    const motivo = (baixa?.motivo ?? '').trim();
    if (semEtiqueta) {
      if (motivo.length < 10) {
        throw new BadRequestException('Explique em pelo menos 10 letras por que esta OP fecha sem etiqueta (ex.: "peças entregues em 12/09, NF 1480").');
      }
      if (motivo.length > 255) throw new BadRequestException('Motivo muito longo (máx. 255 letras).');
    }
    const base = this.baseDaConclusao(op);
    // TETO = o maior entre o cortado e o PLANEJADO, tamanho a tamanho.
    //
    // O corte registrado é um apontamento, não a verdade da fábrica: quem corta
    // mais e não volta na tela deixa o número para trás. Com o teto no cortado,
    // a OP-0205 (44 planejadas, corte lançado como 32) recusava as 12 últimas
    // com "G já está concluído nesta OP" — enquanto a própria tela oferecia
    // essas 12 para avançar. As etiquetas saíam e a OP ficava aberta para
    // sempre. O planejado continua sendo o limite: ninguém etiqueta peça que a
    // ordem não pediu.
    const teto = this.tetoDaConclusao(op);
    const jaFeito = (op.gradeConcluida as Record<string, number> | null) ?? {};

    const agora: Record<string, number> = {};
    let somaAgora = 0;
    for (const [tamanho, qtd] of Object.entries(grade ?? {})) {
      const t = String(tamanho).trim().toUpperCase();
      const n = Number(qtd);
      // OP SEM GRADE é um lote único, e a chave desse lote é "" — é assim que
      // `baseDaConclusao` e `gradeFases` já a representam. Recusar a chave vazia
      // aqui travava a conclusão: na OP-0214 (PV165, 4 peças sem grade) as 4
      // etiquetas saíram e a OP ficou "em produção" para sempre, porque o
      // registro da conclusão era rejeitado com 'Tamanho inválido: ""'.
      if (!t && teto[''] == null) throw new BadRequestException('Informe o tamanho das peças concluídas.');
      if (t.length > 6) throw new BadRequestException(`Tamanho inválido: "${tamanho}".`);
      const rot = t || 'Lote único'; // como a OP sem grade aparece nas mensagens
      if (!Number.isInteger(n) || n < 0) throw new BadRequestException(`Quantidade inválida para ${rot}: "${qtd}".`);
      if (n === 0) continue;
      const restante = Number(teto[t] ?? 0) - Number(jaFeito[t] ?? 0);
      if (restante <= 0) throw new BadRequestException(`${rot} já está concluído nesta OP.`);
      if (n > restante) throw new BadRequestException(`${rot}: faltam ${restante} peça(s), não ${n}.`);
      agora[t] = n; somaAgora += n;
    }
    if (somaAgora <= 0) throw new BadRequestException('Informe ao menos 1 peça para concluir.');

    const novo: Record<string, number> = { ...jaFeito };
    for (const [t, n] of Object.entries(agora)) novo[t] = Number(novo[t] ?? 0) + n;
    const totalConcluido = Object.values(novo).reduce((s, n) => s + n, 0);

    // TRAVA DA ETIQUETA DE COMPOSIÇÃO — no acabamento, não no meio do fluxo.
    //
    // A peça anda livre pela costura; o que ela não pode é virar etiqueta de
    // estoque sem ter a etiqueta de composição impressa. Travar aqui pega o
    // erro antes da peça sair da fábrica sem parar a linha quando a impressora
    // falha. A baixa SEM etiqueta continua passando: ali a peça já foi
    // entregue, e cobrar etiqueta de algo que não está mais aqui não conserta
    // nada.
    if (!semEtiqueta) await this.exigirEtiquetasImpressas(op.id, op.numero, novo);
    const totalBase = Object.values(base).reduce((s, n) => s + Number(n), 0);
    // A OP fecha contra o PLANEJADO, nunca contra o cortado.
    //
    // Fechar contra o cortado apagava a ordem: na OP-0037 o corte registrou só
    // {"G":47} de 233 peças planejadas; concluir esses 47 deu a OP por encerrada
    // e 186 peças (M 80, P 53, GG 27, PP 7 e 19 G) sumiram da produção, embora o
    // pedido ainda precisasse delas. Corte parcial diz quanto JÁ foi cortado,
    // não quanto a ordem vale.
    const alvo = this.alvoDaOp(op);
    const totalAlvo = Object.values(alvo).reduce((s, n) => s + Number(n), 0);
    const completou = totalConcluido >= totalAlvo;
    // `as never`: a simulação só volta para a tela (o controller repassa); não
    // pode virar parte do tipo de retorno de quem conclui de verdade.
    if (baixa?.simular) return { simulado: true, concluidoAgora: agora, totalConcluido, totalAlvo, completou } as never;

    // Peça concluída sai do mapa de fases — senão continuaria contada como "em
    // produção" em alguma etapa depois de já ter virado etiqueta.
    const fases = op.gradeFases ? this.fasesDaOp(op) : null;
    if (fases) {
      for (const [t, n] of Object.entries(agora)) {
        let falta = n;
        // Tira primeiro das fases mais adiantadas: é de lá que a peça pronta saiu.
        for (let i = OpsService.FASES.length - 1; i >= 0 && falta > 0; i--) {
          const f = OpsService.FASES[i]; const g = fases[f]; if (!g || !g[t]) continue;
          const tira = Math.min(falta, Number(g[t]));
          g[t] = Number(g[t]) - tira; falta -= tira;
          if (g[t] <= 0) delete g[t];
          if (!Object.keys(g).length) delete fases[f];
        }
      }
    }
    const resumo = fases ? this.resumoDasFases(fases) : null;

    // Concluiu mais do que o corte apontado? Então o apontamento é que estava
    // atrasado — a peça existe, virou etiqueta. O corte sobe para alcançá-lo,
    // senão a OP ficaria dizendo "cortei 32, etiquetei 44" para sempre.
    const corteAcertado = this.corteAlcancando(op, novo);

    const atualizada = await this.prisma.oP.update({
      where: { id },
      data: {
        gradeConcluida: novo as Prisma.InputJsonValue,
        quantidadeConcluida: totalConcluido,
        // Marca a ordem para sempre: ela fechou SEM peça no estoque. É o que
        // explica, meses depois, por que não existe etiqueta desta OP.
        ...(semEtiqueta ? { baixaSemEtiqueta: true, baixaMotivo: motivo } : {}),
        ...(corteAcertado ?? {}),
        ...(fases ? { gradeFases: fases as Prisma.InputJsonValue } : {}),
        // Completou: fecha. Não completou: NÃO mexe em status — o resto da OP
        // continua em produção, no setor da peça mais atrasada que sobrou.
        ...(completou
          ? { status: 'concluido' as OPStatus, setorAtual: 'Finalizado', progresso: 100 }
          : (resumo && resumo.faseMaisAtrasada ? { setorAtual: resumo.faseMaisAtrasada, progresso: resumo.progresso } : {})),
      },
    });
    // Rastro de quem fechou sem etiqueta e por quê. O interceptor de auditoria
    // só grava "PATCH /ops/12/concluir-parcial", sem o motivo nem as peças — e é
    // justamente o motivo que vai ser perguntado depois.
    // Falhar o log não pode desfazer a baixa (a OP já está gravada), então o
    // erro morre aqui — mas a baixa em si fica registrada na auditoria global.
    if (semEtiqueta) {
      try {
        await this.prisma.log.create({
          data: {
            usuario: baixa?.usuario ?? 'sistema',
            acao: 'OP baixada SEM ETIQUETA',
            entidade: 'ops',
            entidadeId: String(id),
            ip: baixa?.ip,
            detalhe: `${op.numero} · ${somaAgora} peça(s) sem entrada no estoque (${Object.entries(agora).map(([t, n]) => `${t || 'lote único'}: ${n}`).join(' · ')}) · motivo: ${motivo}`,
          },
        });
      } catch {
        /* log é rastro, não pré-requisito */
      }
    }
    return {
      ...atualizada,
      semEtiqueta,
      concluidoAgora: agora,
      totalConcluido,
      totalBase,
      totalAlvo,
      // O que falta PRODUZIR (contra o planejado) e o que dá para etiquetar
      // agora (contra o cortado) são coisas diferentes quando o corte foi parcial.
      restante: this.restanteDaConclusao(alvo, novo),
      // "Dá para etiquetar" continua sendo contra o CORTE — já com o acerto, se
      // esta conclusão passou dele.
      aEtiquetar: this.restanteDaConclusao((corteAcertado?.gradeCortada as Record<string, number>) ?? base, novo),
      aCortar: this.restanteDaConclusao(alvo, (corteAcertado?.gradeCortada as Record<string, number>) ?? base),
      finalizada: completou,
    };
  }

  /**
   * Quanto esta OP pode etiquetar: o maior entre o cortado e o planejado, por
   * tamanho. Cortar a mais é permitido (o schema diz isso), e apontar a menos
   * acontece o tempo todo — nenhum dos dois pode travar a conclusão.
   */
  private tetoDaConclusao(op: OP): Record<string, number> {
    const cortada = this.baseDaConclusao(op);
    const alvo = this.alvoDaOp(op);
    const teto: Record<string, number> = { ...cortada };
    for (const [t, n] of Object.entries(alvo)) teto[t] = Math.max(Number(teto[t] ?? 0), Number(n));
    return teto;
  }

  /**
   * Acerta o corte apontado quando a conclusão passou dele. Devolve `null`
   * quando não há o que mexer — o caso normal.
   */
  private corteAlcancando(op: OP, concluida: Record<string, number>): Prisma.OPUpdateInput | null {
    const cortada = (op.gradeCortada as Record<string, number> | null) ?? null;
    if (!cortada || !Object.keys(cortada).length) return null; // sem apontamento de corte, nada a acertar
    const ajustada: Record<string, number> = { ...cortada };
    let mudou = false;
    for (const [t, n] of Object.entries(concluida)) {
      if (Number(n) > Number(ajustada[t] ?? 0)) { ajustada[t] = Number(n); mudou = true; }
    }
    if (!mudou) return null;
    const total = Object.values(ajustada).reduce((s, n) => s + Number(n), 0);
    const alvo = this.alvoDaOp(op);
    const totalAlvo = Object.values(alvo).reduce((s, n) => s + Number(n), 0);
    return {
      gradeCortada: ajustada as Prisma.InputJsonValue,
      quantidadeCortada: total,
      corteParcial: total < totalAlvo,
    };
  }

  /** Quanto a ORDEM vale: o planejado. É contra ele que a OP fecha. */
  private alvoDaOp(op: OP): Record<string, number> {
    const planejada = (op.gradeTamanhos as Record<string, number> | null) ?? null;
    if (planejada && Object.keys(planejada).length) return planejada;
    return { '': op.quantidade };
  }

  /** Fases da produção, na ordem. Igual à tela — é a mesma régua. */
  private static readonly FASES = ['Risco CAD', 'Corte', 'Separação 1', 'Estamparia/Bordado', 'Separação 2', 'Costura', 'Acabamento'];
  private static readonly PROG: Record<string, number> = {
    'Risco CAD': 5, Corte: 15, 'Separação 1': 30, 'Estamparia/Bordado': 45, 'Separação 2': 60, Costura: 75, Acabamento: 90,
  };

  /**
   * O que ainda está em produção: tudo que a ordem deve menos o já etiquetado —
   * o que já foi cortado E o que ainda falta cortar.
   *
   * Contava só o cortado, e peça não cortada sumia do mapa de fases. Na OP-0204
   * (2 G2 planejadas, corte apontado como 1, 1 etiquetada) o mapa ficava vazio:
   * a tela oferecia a peça que falta e o avanço respondia 'G2 não tem peça em
   * "Separação 1"'. Agora ela aparece — em **Corte**, que é onde ela está de
   * verdade (ver `fasesDaOp`), e não na fase das que já foram cortadas.
   */
  private pendenteDaOp(op: OP): Record<string, number> {
    const pendente = this.pendenteCortado(op);
    for (const [t, n] of Object.entries(this.porCortarDaOp(op))) {
      pendente[t] = Number(pendente[t] ?? 0) + n;
    }
    return pendente;
  }

  /** Cortado e ainda não etiquetado: o que está andando pelas fases. */
  private pendenteCortado(op: OP): Record<string, number> {
    const base = this.baseDaConclusao(op);
    const feito = (op.gradeConcluida as Record<string, number> | null) ?? {};
    const pendente: Record<string, number> = {};
    for (const [t, n] of Object.entries(base)) {
      const r = Number(n) - Number(feito[t] ?? 0);
      if (r > 0) pendente[t] = r;
    }
    return pendente;
  }

  /**
   * O que a ordem ainda deve e o corte apontado não cobre — peça que está na
   * fila do CORTE. Sem apontamento de corte não há o que separar: o pendente
   * inteiro está na fase em que a OP se diz.
   */
  private porCortarDaOp(op: OP): Record<string, number> {
    const cortada = (op.gradeCortada as Record<string, number> | null) ?? null;
    if (!cortada || !Object.keys(cortada).length) return {};
    const out: Record<string, number> = {};
    for (const [t, n] of Object.entries(this.alvoDaOp(op))) {
      const r = Number(n) - Number(cortada[t] ?? 0);
      if (r > 0) out[t] = r;
    }
    return out;
  }

  /**
   * Onde cada tamanho está hoje. Sem registro por fase, tudo está em setorAtual.
   *
   * O mapa é CONFERIDO contra o pendente real antes de ser usado: registrar o
   * corte, mexer na grade ou forçar o setor pela tela de ajuste mudam a verdade
   * da OP sem passar por aqui, e um mapa velho fazia o avanço dizer "não há peça
   * nesta fase" numa OP cheia de peça (OP-0205: mapa em Corte com a grade
   * planejada, OP já em Separação 1 com só 12 peças cortadas). Quando os totais
   * por tamanho não batem, o mapa é refeito a partir do que a OP tem de fato.
   */
  private fasesDaOp(op: OP): Record<string, Record<string, number>> {
    const pendente = this.pendenteDaOp(op);
    const atual = (op.gradeFases as Record<string, Record<string, number>> | null) ?? null;
    if (atual && Object.keys(atual).length && this.mapaConfere(op, atual, pendente)) {
      return JSON.parse(JSON.stringify(atual));
    }
    return this.mapaNumaFase(op, this.faseConhecida(op.setorAtual) ?? 'Separação 1') ?? {};
  }

  /** O mapa de fases bate, tamanho a tamanho, com o que a OP ainda tem em produção? */
  private mapaConfere(op: OP, mapa: Record<string, Record<string, number>>, pendente: Record<string, number>): boolean {
    const soma: Record<string, number> = {};
    for (const g of Object.values(mapa)) {
      for (const [t, n] of Object.entries(g ?? {})) if (Number(n) > 0) soma[t] = (soma[t] ?? 0) + Number(n);
    }
    const tams = new Set([...Object.keys(soma), ...Object.keys(pendente)]);
    for (const t of tams) if (Number(soma[t] ?? 0) !== Number(pendente[t] ?? 0)) return false;
    // O total pode bater e o mapa ainda estar velho: a OP que já passou do
    // corte não pode ter, EM CORTE, mais peça do que ainda falta cortar. Era o
    // caso do mapa escrito antes do corte ser apontado — ele segurava a grade
    // inteira em "Corte" e o avanço não achava peça na fase real da OP.
    const emCorte = mapa.Corte ?? {};
    if (Object.keys(emCorte).length && (this.faseConhecida(op.setorAtual) ?? 'Separação 1') !== 'Corte') {
      const porCortar = this.porCortarDaOp(op);
      for (const [t, n] of Object.entries(emCorte)) {
        if (Number(n) > Number(porCortar[t] ?? 0)) return false;
      }
    }
    return true;
  }

  /**
   * Mapa de fases refeito do zero (usado quando a OP é remexida): o que já foi
   * cortado na fase indicada, o que ainda falta cortar em CORTE. Separar os
   * dois é o que impede "cortei 6 de 22, acabou o tecido" de virar 22 peças em
   * Separação 1 — e, do outro lado, impede a peça não cortada de sumir do mapa.
   */
  private mapaNumaFase(op: OP, fase: string): Record<string, Record<string, number>> | null {
    const mapa: Record<string, Record<string, number>> = {};
    const emFluxo = this.pendenteCortado(op);
    if (Object.keys(emFluxo).length) mapa[fase] = emFluxo;
    for (const [t, n] of Object.entries(this.porCortarDaOp(op))) {
      mapa.Corte = mapa.Corte ?? {};
      mapa.Corte[t] = Number(mapa.Corte[t] ?? 0) + n;
    }
    return mapa;
  }

  /** Normaliza o setor gravado para um nome de fase conhecido ("Separação 1 · corte parcial" → "Separação 1"). */
  private faseConhecida(setor?: string | null): string | null {
    const s = (setor ?? '').toLowerCase();
    for (let i = OpsService.FASES.length - 1; i >= 0; i--) {
      if (s.includes(OpsService.FASES[i].toLowerCase())) return OpsService.FASES[i];
    }
    return null;
  }

  /**
   * Avança parte da grade para a próxima fase. Serve para priorizar um tamanho —
   * adiantar o GG para entregar parcial — sem arrastar a grade inteira junto.
   */
  /**
   * TRAVA POR SETOR. A área (`@Areas`) diz em que tela o usuário entra; não
   * basta no chão de fábrica, onde todo mundo da produção usa a MESMA tela e
   * qualquer um podia empurrar qualquer OP de qualquer etapa.
   *
   * A etapa de ORIGEM é que manda: quem entrega é quem terminou o serviço.
   * Lê os setores do banco a cada movimento, e não do token, para que tirar ou
   * dar um setor valha na hora — permissão que só entra no próximo login é
   * permissão que não serve quando mais se precisa dela.
   *
   * Sem usuário identificado (rotina interna, script), não trava.
   */
  private async exigirSetor(usuarioId: number | undefined, fase: string | null | undefined): Promise<void> {
    if (!usuarioId) return;
    const u = await this.prisma.usuario.findUnique({ where: { id: usuarioId }, select: { setoresOp: true } });
    if (podeMoverFase(u?.setoresOp, fase)) return;
    throw new ForbiddenException(recadoDeBloqueio(u?.setoresOp, fase));
  }

  async avancarFaseParcial(id: number, de: string, para: string, grade: Record<string, unknown>, empresaId: number, usuarioId?: number) {
    await this.exigirSetor(usuarioId, de);
    const op = await this.findOne(id, empresaId);
    const iDe = OpsService.FASES.indexOf(de);
    const iPara = OpsService.FASES.indexOf(para);
    if (iDe < 0) throw new BadRequestException(`Fase de origem desconhecida: "${de}".`);
    if (iPara < 0) throw new BadRequestException(`Fase de destino desconhecida: "${para}".`);
    if (iPara <= iDe) throw new BadRequestException('A fase de destino tem de vir depois da de origem.');

    const fases = this.fasesDaOp(op);
    const naOrigem = fases[de] ?? {};
    const mover: Record<string, number> = {};
    let soma = 0;
    for (const [tamanho, qtd] of Object.entries(grade ?? {})) {
      const t = String(tamanho).trim().toUpperCase();
      const n = Number(qtd);
      if (!Number.isInteger(n) || n < 0) throw new BadRequestException(`Quantidade inválida para ${t}: "${qtd}".`);
      if (n === 0) continue;
      const tem = Number(naOrigem[t] ?? 0);
      if (tem <= 0) throw new BadRequestException(`${t} não tem peça em "${de}".`);
      if (n > tem) throw new BadRequestException(`${t}: há ${tem} peça(s) em "${de}", não ${n}.`);
      mover[t] = n; soma += n;
    }
    if (soma <= 0) throw new BadRequestException('Informe ao menos 1 peça para avançar.');

    for (const [t, n] of Object.entries(mover)) {
      naOrigem[t] = Number(naOrigem[t]) - n;
      if (naOrigem[t] <= 0) delete naOrigem[t];
      fases[para] = fases[para] ?? {};
      fases[para][t] = Number(fases[para][t] ?? 0) + n;
    }
    if (!Object.keys(naOrigem).length) delete fases[de]; else fases[de] = naOrigem;

    const resumo = this.resumoDasFases(fases);
    const atualizada = await this.prisma.oP.update({
      where: { id },
      data: {
        gradeFases: fases as Prisma.InputJsonValue,
        // O setor da OP passa a ser a fase MAIS ATRASADA que ainda tem peça: a
        // ordem não está pronta enquanto a peça mais lenta não chegar lá.
        setorAtual: resumo.faseMaisAtrasada ?? op.setorAtual,
        progresso: resumo.progresso,
        status: 'em_producao' as OPStatus,
      },
    });
    return { ...atualizada, fases, moveu: mover, total: soma, resumo };
  }

  /** Fase mais atrasada e progresso ponderado pelas peças. */
  private resumoDasFases(fases: Record<string, Record<string, number>>) {
    let faseMaisAtrasada: string | null = null;
    let pecas = 0, soma = 0;
    for (const fase of OpsService.FASES) {
      const g = fases[fase]; if (!g) continue;
      const n = Object.values(g).reduce((s, x) => s + Number(x), 0);
      if (n <= 0) continue;
      if (!faseMaisAtrasada) faseMaisAtrasada = fase;
      pecas += n; soma += n * (OpsService.PROG[fase] ?? 0);
    }
    return { faseMaisAtrasada, progresso: pecas ? Math.round(soma / pecas) : 0, pecas };
  }

  /** O que ainda dá para concluir: o CORTADO quando houve corte, senão o planejado. */
  private baseDaConclusao(op: OP): Record<string, number> {
    const cortada = (op.gradeCortada as Record<string, number> | null) ?? null;
    if (cortada && Object.keys(cortada).length) return cortada;
    const planejada = (op.gradeTamanhos as Record<string, number> | null) ?? null;
    if (planejada && Object.keys(planejada).length) return planejada;
    return { '': op.quantidade }; // OP sem grade: um lote só
  }

  private restanteDaConclusao(base: Record<string, number>, feito: Record<string, number>): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [t, n] of Object.entries(base)) {
      const r = Number(n) - Number(feito[t] ?? 0);
      if (r > 0) out[t] = r;
    }
    return out;
  }

  async updateProgresso(id: number, dto: UpdateOpProgressoDto, empresaId: number): Promise<OP> {
    await this.findOne(id, empresaId);
    return this.prisma.oP.update({
      where: { id },
      data: { progresso: dto.progresso },
    });
  }

  /**
   * Etiqueta do fardo (corte) para impressão na Zebra. Monta os dados e o ZPL
   * com código de barras da OP — o cortador cola no fardo em vez de escrever.
   */
  async etiqueta(id: number, empresaId: number, destino?: string) {
    const op = await this.prisma.oP.findUnique({
      where: { id },
      include: {
        pedido: { select: { empresaId: true, numero: true, obs: true, cliente: { select: { nome: true } } } },
      },
    });
    if (!op || (op.empresaId ?? op.pedido?.empresaId) !== empresaId) throw new NotFoundException(`OP ${id} não encontrada.`);
    const produto = op.produtoId
      ? await this.prisma.produto.findUnique({ where: { id: op.produtoId }, select: { codigo: true, descricao: true, cor: true } })
      : null;

    const grade = (op.gradeTamanhos as Record<string, number> | null) ?? {};
    const gradeTxt = Object.keys(grade).length
      ? Object.entries(grade).map(([t, q]) => `${t}=${q}`).join('  ')
      : '-';
    // Conclusão parcial: a tela precisa saber o que FALTA, não o total planejado,
    // senão a 2ª rodada de etiquetas repete o que já saiu na 1ª.
    const baseConc = this.baseDaConclusao(op);
    const feitoConc = (op.gradeConcluida as Record<string, number> | null) ?? {};
    const restanteConc = this.restanteDaConclusao(baseConc, feitoConc);
    // Excedente do corte: o que passou do planejado em cada tamanho. Essas peças
    // não são do pedido — na conclusão elas vão para estoque livre.
    const excedenteConc: Record<string, number> = {};
    for (const [t, n] of Object.entries(baseConc)) {
      const sobra = Number(n) - Number(grade[t] ?? 0);
      if (sobra > 0) excedenteConc[t] = sobra;
    }
    // Cor: prioriza a cor da OP (veio do item do pedido), depois a cor do
    // cadastro do produto e, por último, a observação do pedido ("Cor: X").
    const corMatch = /cor\s*:\s*([^·|\n]+)/i.exec(op.pedido?.obs ?? '');
    const cor = (op.cor ?? '').trim() || (produto?.cor ?? '').trim() || (corMatch ? corMatch[1].trim() : '') || '-';
    // Rastreio: lotes do fornecedor dos materiais conferidos no romaneio da OP.
    const rom = (op.romaneioMateriais as unknown as RomLinha[]) ?? [];
    const lotes = [...new Set(rom.flatMap((r) => r.lotes ?? []).filter(Boolean))];
    const loteTxt = lotes.length ? lotes.join(', ') : '-';
    const dados = {
      op: op.numero,
      pedido: op.pedido?.numero ?? '-',
      // O ID é o que permite reservar a peça PARA o pedido ao finalizar a OP.
      // Sem ele a etiqueta nascia reservada e solta, sem apontar para ninguém.
      pedidoId: op.pedidoId ?? null,
      // E o produtoId é o que a CONFERÊNCIA usa para casar a etiqueta com a linha
      // do pedido. Sem ele a peça era recusada com "não faz parte deste pedido",
      // mesmo sendo exatamente a peça certa (EXP-0121/PV112, out/2026).
      produtoId: op.produtoId ?? null,
      cliente: op.pedido?.cliente?.nome ?? '-',
      produto: produto ? `${produto.codigo} · ${produto.descricao}` : '-',
      quantidade: op.quantidade,
      grade: gradeTxt,
      gradeObj: grade,
      // Para a tela de conclusão (parcial ou total):
      gradeBaseObj: baseConc,            // o que existe de fato (cortado, ou planejado)
      gradeConcluidaObj: feitoConc,      // o que já foi etiquetado em rodadas anteriores
      gradeRestanteObj: restanteConc,    // o que ainda dá para concluir
      gradeExcedenteObj: excedenteConc,  // peças a mais do corte (vão p/ estoque livre)
      quantidadeConcluida: op.quantidadeConcluida ?? 0,
      cor,
      lote: loteTxt,
      destino: destino?.trim() || op.setorAtual || '-',
    };
    // Código de barras Code128 do número da OP (para bipar o fardo).
    let barcode: string | null = null;
    try {
      const bc = await bwipjs.toBuffer({ bcid: 'code128', text: op.numero, scale: 3, height: 16, includetext: false, padding: 0 });
      barcode = 'data:image/png;base64,' + bc.toString('base64');
    } catch { /* se falhar, a etiqueta cai no número em texto */ }
    return { dados: { ...dados, barcode }, zpl: this.montarZpl(dados) };
  }

  /** ZPL para etiqueta ~100x80mm @203dpi (Code128 da OP). */
  private montarZpl(d: { op: string; pedido: string; cliente: string; produto: string; quantidade: number; grade: string; cor: string; lote: string; destino: string }): string {
    const s = (v: string | number) => String(v).replace(/[\^~]/g, ' ').slice(0, 40);
    return [
      '^XA',
      '^CI28', // UTF-8
      '^CF0,34',
      `^FO24,24^FDGRUPO CHERKESIAN^FS`,
      '^CF0,28',
      `^FO24,70^FDOP: ${s(d.op)}   PED: ${s(d.pedido)}^FS`,
      `^FO24,108^FDCliente: ${s(d.cliente)}^FS`,
      `^FO24,146^FDProduto: ${s(d.produto)}^FS`,
      `^FO24,184^FDGrade: ${s(d.grade)}^FS`,
      `^FO24,222^FDQtd total: ${d.quantidade}   Cor: ${s(d.cor)}^FS`,
      `^FO24,258^FDLote tecido: ${s(d.lote)}^FS`,
      '^CF0,32',
      `^FO24,300^FDDESTINO: ${s(d.destino)}^FS`,
      `^FO24,352^BY3^BCN,110,Y,N,N^FD${s(d.op)}^FS`,
      '^XZ',
    ].join('\n');
  }
}
