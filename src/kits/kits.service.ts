import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Kit } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { proximoSequencial } from '../common/utils/codigo.util';

// bwip-js gera o código de barras (Code128) do controle de facção como PNG base64.
const bwipjs = require('bwip-js') as { toBuffer: (opts: Record<string, unknown>) => Promise<Buffer> };
import {
  AlterarLoteKitDto,
  AtribuirCaixaDto,
  BiparKitDto,
  CreateLoteDto,
  CriarKitsDeOpDto,
  ExpedirKitDto,
  RetornarKitDto,
  UnificarKitsDto,
} from './dto/kits.dto';
import {
  Grade,
  KitParaUnir,
  chaveDoPacote,
  descreverGrade,
  gradeDoKit,
  linhasDaGrade,
  motivoNaoUnifica,
  normalizarGrade,
  resumoTamanhos,
  somarGrades,
  subtrairGrade,
  tirarDaGrade,
  totalPecas,
} from './grade-kit';

/** Máquina de estados do KIT (PRD). */
const FLUXO = ['criado', 'em_corte', 'aguardando_expedicao', 'em_faccao', 'retornado', 'em_conferencia', 'finalizado'] as const;

/** Kit absorvido por outro na unificação — fica fora de toda lista e de todo total. */
const VIVOS = { unificadoEmId: null } as const;

@Injectable()
export class KitsService {
  constructor(private readonly prisma: PrismaService) {}

  // ===================== LOTES DE TECIDO =====================
  listarLotes(empresaId: number) {
    return this.prisma.loteTecido.findMany({ where: { empresaId }, orderBy: { id: 'desc' } });
  }

  async criarLote(dto: CreateLoteDto, empresaId: number, usuario: string) {
    const existe = await this.prisma.loteTecido.findFirst({ where: { empresaId, codigoLote: dto.codigoLote } });
    if (existe) throw new ConflictException(`Lote ${dto.codigoLote} já cadastrado.`);
    return this.prisma.loteTecido.create({
      data: {
        empresaId,
        codigoLote: dto.codigoLote.trim(),
        materialId: dto.materialId,
        codigoTecido: dto.codigoTecido,
        descricaoTecido: dto.descricaoTecido,
        corTecido: dto.corTecido,
        fornecedorId: dto.fornecedorId,
        fornecedorNome: dto.fornecedorNome,
        nfCompra: dto.nfCompra,
        dataRecebimento: dto.dataRecebimento ? new Date(dto.dataRecebimento) : undefined,
        criadoPor: usuario,
      },
    });
  }

  // ===================== KITS =====================
  /**
   * Kits da tela. Por padrão SEM os finalizados.
   *
   * O kit finalizado já cumpriu o ciclo: cortou, foi, voltou, foi conferido.
   * Ele não tem mais ação nenhuma e era mais da METADE da lista (102 de 185),
   * empurrando para baixo justamente o que precisa de alguém — o que está na
   * oficina e o que voltou para conferir.
   *
   * `status` explícito manda: `finalizado` mostra só eles, `todos` mostra tudo.
   * A BUSCA não passa por aqui, então kit finalizado continua achável pelo código.
   */
  async listar(empresaId: number, status?: string) {
    const filtro = (status ?? '').trim().toLowerCase();
    const onde =
      filtro === 'todos' ? {}
      : filtro ? { status: filtro }
      : { status: { not: 'finalizado' } };
    const kits = await this.prisma.kit.findMany({
      where: { empresaId, ...VIVOS, ...onde },
      include: { lote: { select: { codigoLote: true, nfCompra: true } } },
      orderBy: { id: 'desc' },
      take: 500,
    });
    return kits.map((k) => this.comGrade(k));
  }

  /** Acrescenta a grade já pronta p/ a tela (o kit de um tamanho vira grade de uma linha). */
  private comGrade<T extends { grade?: unknown; tamanho?: string | null; pecasTotal?: number | null }>(kit: T) {
    const grade = gradeDoKit(kit);
    return { ...kit, grade, gradeLinhas: linhasDaGrade(grade), gradeTexto: descreverGrade(grade) };
  }

  async detalhe(id: number, empresaId: number) {
    const kit = await this.prisma.kit.findUnique({
      where: { id },
      include: { lote: true, eventos: { orderBy: { id: 'desc' } } },
    });
    if (!kit || kit.empresaId !== empresaId) throw new NotFoundException(`Kit ${id} não encontrado.`);
    return this.comGrade(kit);
  }

  /** Busca por múltiplos campos (número, pedido, cliente, modelo, cor, tamanho, facção, lote...). */
  async buscar(empresaId: number, q: string) {
    const termo = (q ?? '').trim();
    if (!termo) return [];
    const cod = this.extrairCodigo(termo);
    const achados = await this.prisma.kit.findMany({
      where: {
        empresaId,
        OR: [
          { codigo: { contains: cod, mode: 'insensitive' } },
          { clienteNome: { contains: termo, mode: 'insensitive' } },
          { modelo: { contains: termo, mode: 'insensitive' } },
          { variante: { contains: termo, mode: 'insensitive' } },
          { cor: { contains: termo, mode: 'insensitive' } },
          // `contains`, e não `equals`: no kit unificado o campo guarda o resumo
          // da grade ("M·G·GG"), então procurar por "GG" tem de achar o pacote.
          { tamanho: { contains: termo, mode: 'insensitive' } },
          { faccaoNome: { contains: termo, mode: 'insensitive' } },
          { ordemProducao: { contains: termo, mode: 'insensitive' } },
          { ordemCorte: { contains: termo, mode: 'insensitive' } },
          { enfesto: { contains: termo, mode: 'insensitive' } },
          { lote: { codigoLote: { contains: termo, mode: 'insensitive' } } },
          { lote: { codigoTecido: { contains: termo, mode: 'insensitive' } } },
          { lote: { nfCompra: { contains: termo, mode: 'insensitive' } } },
        ],
      },
      include: { lote: { select: { codigoLote: true } } },
      orderBy: { id: 'desc' },
      take: 300,
    });
    // A busca mostra TAMBÉM o kit absorvido: quem digita um código antigo precisa
    // ver para onde ele foi, não um "não encontrado".
    return achados.map((k) => this.comGrade(k));
  }

  /** Consulta por lote: todos os kits + resumo (produzidos/retornados/pendentes). */
  async porLote(empresaId: number, codigoLote: string) {
    const lote = await this.prisma.loteTecido.findFirst({ where: { empresaId, codigoLote } });
    if (!lote) throw new NotFoundException(`Lote ${codigoLote} não encontrado.`);
    const kits = await this.prisma.kit.findMany({ where: { empresaId, loteTecidoId: lote.id }, orderBy: { id: 'desc' } });
    const resumo = {
      totalKits: kits.length,
      pecas: kits.reduce((s, k) => s + k.pecasTotal, 0),
      emFaccao: kits.filter((k) => k.status === 'em_faccao').length,
      retornados: kits.filter((k) => ['retornado', 'em_conferencia', 'finalizado'].includes(k.status)).length,
      pendentesExpedicao: kits.filter((k) => k.status === 'aguardando_expedicao').length,
      pedidos: [...new Set(kits.map((k) => k.pedidoId).filter(Boolean))],
      faccoes: [...new Set(kits.map((k) => k.faccaoNome).filter(Boolean))],
    };
    return { lote, resumo, kits };
  }

  /**
   * Gera os KITS de uma OP a partir da grade cortada, vinculando ao LOTE do tecido.
   *
   * PADRÃO: UM kit com a grade inteira — porque a leva toda vai para a MESMA
   * oficina. É um pacote, uma etiqueta, uma OS, uma bipada. Quem precisar de um
   * pacote por tamanho (oficinas diferentes, corte em dias diferentes) manda
   * `separarPorTamanho: true` e volta ao comportamento antigo.
   */
  async criarDeOp(dto: CriarKitsDeOpDto, empresaId: number, usuario: string) {
    const op = await this.prisma.oP.findUnique({
      where: { id: dto.opId },
      include: { pedido: { select: { empresaId: true, numero: true, obs: true, cliente: { select: { nome: true } } } } },
    });
    if (!op || (op.empresaId ?? op.pedido?.empresaId) !== empresaId) throw new NotFoundException(`OP ${dto.opId} não encontrada.`);

    // Lote de tecido é opcional: pode ser vinculado depois (rastreabilidade).
    const lote = dto.loteTecidoId ? await this.prisma.loteTecido.findUnique({ where: { id: dto.loteTecidoId } }) : null;
    if (dto.loteTecidoId && (!lote || lote.empresaId !== empresaId)) throw new NotFoundException(`Lote ${dto.loteTecidoId} não encontrado.`);

    // O kit nasce do que foi REALMENTE cortado (gradeCortada); se o corte ainda não
    // foi confirmado, usa a grade planejada da OP como base.
    const grade =
      (op.gradeCortada as Record<string, number> | null) ??
      (op.gradeTamanhos as Record<string, number> | null) ??
      {};
    const tamanhos = Object.entries(grade).filter(([, q]) => Number(q) > 0);
    if (!tamanhos.length) {
      throw new BadRequestException('A OP não tem grade definida. Confirme o corte (✂ Corte) ou defina a grade de tamanhos antes de gerar os kits.');
    }
    // Fase/operação desta leva (Estamparia, Costura, Lavanderia…). Permite gerar
    // várias levas da MESMA OP em fases diferentes (ex.: 1ª p/ estamparia, 2ª p/ costura).
    const fase = (dto.operacaoFaccao ?? '').trim();
    // Evita duplicar kits da mesma OP NA MESMA FASE (fases diferentes podem coexistir).
    const kitsOp = await this.prisma.kit.findMany({ where: { empresaId, opId: op.id }, select: { operacaoFaccao: true } });
    const jaMesmaFase = kitsOp.filter((k) => (k.operacaoFaccao ?? '').trim().toLowerCase() === fase.toLowerCase()).length;
    if (jaMesmaFase > 0) {
      throw new ConflictException(
        `A OP ${op.numero} já possui ${jaMesmaFase} kit(s)${fase ? ` na fase "${fase}"` : ' gerado(s)'}.` +
        (fase ? ' Escolha outra fase para gerar uma nova leva.' : ' Informe a fase/operação (ex.: Costura) para gerar uma nova leva.'),
      );
    }

    const produto = op.produtoId ? await this.prisma.produto.findUnique({ where: { id: op.produtoId }, select: { descricao: true } }) : null;
    const corMatch = /cor\s*:\s*([^·|\n]+)/i.exec(op.pedido?.obs ?? '');
    // Prioridade: cor informada no kit → cor da OP (veio do pedido) → obs do pedido.
    const cor = dto.cor?.trim() || op.cor?.trim() || (corMatch ? corMatch[1].trim() : undefined);
    const pecasPorJogo = dto.pecasPorJogo && dto.pecasPorJogo > 0 ? dto.pecasPorJogo : 1;
    const agora = new Date();

    const base = {
      empresaId,
      pedidoId: op.pedidoId,
      opId: op.id,
      loteTecidoId: lote?.id ?? undefined,
      clienteNome: op.pedido?.cliente?.nome,
      modelo: produto?.descricao,
      cor,
      ordemProducao: op.numero,
      ordemCorte: dto.ordemCorte,
      enfesto: dto.enfesto,
      mesaCorte: dto.mesaCorte,
      operadorCorte: dto.operadorCorte || usuario,
      dataCorte: agora,
      faccaoId: dto.faccaoId,
      faccaoNome: dto.faccaoNome,
      operacaoFaccao: fase || undefined,
      caixa: dto.caixa,
      status: 'aguardando_expedicao',
      criadoPor: usuario,
    };
    const sufixo = `${fase ? ' · fase ' + fase : ''}${lote ? ' · lote ' + lote.codigoLote : ''}`;

    // Um pacote por tamanho (comportamento antigo, sob pedido).
    if (dto.separarPorTamanho) {
      const criados: Kit[] = [];
      for (const [tamanho, qtd] of tamanhos) {
        const jogos = Number(qtd);
        const kit = await this.prisma.kit.create({
          data: {
            ...base,
            codigo: await this.proximoCodigoKit(agora),
            tamanho: tamanho.toUpperCase(),
            jogos,
            pecasTotal: jogos * pecasPorJogo,
            eventos: { create: { empresaId, evento: 'criado', detalhe: `Kit ${tamanho} · ${jogos} jogo(s)${sufixo}`, usuario } },
          },
        });
        criados.push(kit);
      }
      return { op: op.numero, lote: lote?.codigoLote ?? null, total: criados.length, unificado: false, kits: criados };
    }

    // PADRÃO: um único kit com a grade inteira.
    const gradePecas: Grade = {};
    let jogosTotal = 0;
    for (const [tamanho, qtd] of tamanhos) {
      const jogos = Number(qtd);
      jogosTotal += jogos;
      gradePecas[tamanho.toUpperCase()] = jogos * pecasPorJogo;
    }
    const kit = await this.prisma.kit.create({
      data: {
        ...base,
        codigo: await this.proximoCodigoKit(agora),
        tamanho: resumoTamanhos(gradePecas),
        grade: gradePecas,
        jogos: jogosTotal,
        pecasTotal: totalPecas(gradePecas),
        eventos: { create: { empresaId, evento: 'criado', detalhe: `Kit único da OP · ${descreverGrade(gradePecas)} = ${totalPecas(gradePecas)} peça(s)${sufixo}`, usuario } },
      },
    });
    return { op: op.numero, lote: lote?.codigoLote ?? null, total: 1, unificado: true, kits: [kit] };
  }

  // ===================== UNIFICAÇÃO (vários kits → um pacote) =====================
  /**
   * Junta kits que vão para a MESMA oficina num kit só.
   *
   * O sobrevivente é o mais antigo (menor id) — ele mantém o código, porque é o
   * que costuma já estar numa etiqueta impressa. Os outros não somem: ficam
   * marcados como unificados e apontando para ele, então bipar um código velho
   * continua caindo no kit certo em vez de dar "não encontrado".
   */
  async unificar(dto: UnificarKitsDto, empresaId: number, usuario: string, ip?: string) {
    const ids = [...new Set(dto.kitIds)];
    const kits = await this.prisma.kit.findMany({ where: { id: { in: ids }, empresaId }, orderBy: { id: 'asc' } });
    if (kits.length !== ids.length) throw new NotFoundException('Um ou mais kits não foram encontrados nesta empresa.');

    const impedimento = motivoNaoUnifica(kits as unknown as KitParaUnir[]);
    if (impedimento) throw new ConflictException(impedimento);

    const [principal, ...absorvidos] = kits;
    const grade = somarGrades(kits.map((k) => gradeDoKit(k)));
    const pecas = totalPecas(grade);
    const jogos = kits.reduce((s, k) => s + (k.jogos || 0), 0);
    const codigosAbsorvidos = absorvidos.map((k) => k.codigo);
    // A caixa só continua valendo se era a mesma em todos — senão, some (seria mentira).
    const caixas = new Set(kits.map((k) => (k.caixa ?? '').trim()).filter(Boolean));
    const caixa = caixas.size === 1 ? [...caixas][0] : null;

    const unificado = await this.prisma.$transaction(async (tx) => {
      const k = await tx.kit.update({
        where: { id: principal.id },
        data: { grade, tamanho: resumoTamanhos(grade), jogos, pecasTotal: pecas, caixa },
      });
      await tx.kit.updateMany({
        where: { id: { in: absorvidos.map((x) => x.id) } },
        data: { status: 'unificado', unificadoEmId: principal.id },
      });
      await tx.kitEvento.create({
        data: { empresaId, kitId: principal.id, evento: 'unificado', usuario, ip,
          detalhe: `Absorveu ${codigosAbsorvidos.length} kit(s): ${codigosAbsorvidos.join(', ')} · grade ${descreverGrade(grade)} = ${pecas} peça(s)` },
      });
      for (const a of absorvidos) {
        await tx.kitEvento.create({
          data: { empresaId, kitId: a.id, evento: 'unificado', usuario, ip,
            detalhe: `Unificado no kit ${principal.codigo} (${a.tamanho} · ${a.pecasTotal} peça(s)). Bipar este código cai no kit ${principal.codigo}.` },
        });
      }
      return k;
    }, { maxWait: 15_000, timeout: 30_000 });

    return {
      kit: this.comGrade(unificado),
      absorvidos: codigosAbsorvidos,
      mensagem: `${kits.length} kits viraram um só: ${principal.codigo} · ${descreverGrade(grade)} = ${pecas} peça(s).`,
    };
  }

  /**
   * Grupos de kits que PODEM virar um só — mesma OP, mesma cor, mesma operação,
   * mesmo destino e mesmo estágio, nenhum deles já numa OS.
   */
  async candidatosUnificacao(empresaId: number) {
    const kits = await this.prisma.kit.findMany({
      where: { empresaId, ...VIVOS, status: { in: ['criado', 'em_corte', 'aguardando_expedicao'] }, OR: [{ controleFaccao: null }, { controleFaccao: '' }] },
      orderBy: { id: 'asc' },
      take: 500,
    });
    const grupos = new Map<string, typeof kits>();
    for (const k of kits) {
      const chave = chaveDoPacote(k as unknown as KitParaUnir);
      const arr = grupos.get(chave) ?? [];
      arr.push(k);
      grupos.set(chave, arr);
    }
    return [...grupos.values()]
      .filter((ks) => ks.length > 1)
      .map((ks) => {
        const grade = somarGrades(ks.map((k) => gradeDoKit(k)));
        return {
          op: ks[0].ordemProducao,
          opId: ks[0].opId,
          modelo: ks[0].modelo,
          cor: ks[0].cor,
          cliente: ks[0].clienteNome,
          faccao: ks[0].faccaoNome,
          operacao: ks[0].operacaoFaccao,
          status: ks[0].status,
          kitIds: ks.map((k) => k.id),
          codigos: ks.map((k) => k.codigo),
          totalKits: ks.length,
          pecas: totalPecas(grade),
          gradeTexto: descreverGrade(grade),
        };
      })
      .sort((a, b) => b.totalKits - a.totalKits);
  }

  // ===================== EXPEDIÇÃO / RETORNO (idempotentes) =====================
  async expedir(dto: ExpedirKitDto, empresaId: number, usuario: string, ip?: string) {
    const kit = await this.acharPorCodigo(dto.codigo, empresaId);
    if (kit.status === 'em_faccao') {
      return { ja: true, mensagem: `Kit ${kit.codigo} já expedido em ${this.fmt(kit.expedidoEm)} por ${kit.expedidoPor ?? '—'}.`, kit };
    }
    if (kit.status !== 'aguardando_expedicao') {
      throw new ConflictException(`Kit ${kit.codigo} não pode ser expedido (status atual: ${kit.status}).`);
    }
    // Gera o nº de OS automático (sequencial) se o kit ainda não tiver um.
    const osNum = kit.controleFaccao || (await this.gerarControleFaccao(new Date()));
    const atualizado = await this.prisma.$transaction(async (tx) => {
      const k = await tx.kit.update({
        where: { id: kit.id },
        data: {
          status: 'em_faccao',
          expedidoEm: new Date(),
          expedidoPor: usuario,
          faccaoNome: dto.faccaoNome ?? kit.faccaoNome,
          controleFaccao: osNum,
          transportador: dto.transportador,
          remessaNfNumero: dto.remessaNf ?? kit.remessaNfNumero,
          obs: dto.obs ?? kit.obs,
        },
      });
      await tx.kitEvento.create({ data: { empresaId, kitId: kit.id, evento: 'expedido', detalhe: `Facção: ${k.faccaoNome ?? '—'} · OS ${osNum}${dto.remessaNf ? ' · NF remessa: ' + dto.remessaNf : ''}${dto.transportador ? ' · Transp.: ' + dto.transportador : ''}`, usuario, ip } });
      return k;
    }, { maxWait: 15_000, timeout: 30_000 });
    return { ja: false, mensagem: `Kit ${kit.codigo} expedido (OS ${osNum}) para ${atualizado.faccaoNome ?? 'facção'}.`, kit: atualizado };
  }

  async retornar(dto: RetornarKitDto, empresaId: number, usuario: string, ip?: string) {
    const kit = await this.acharPorCodigo(dto.codigo, empresaId);
    if (['retornado', 'em_conferencia', 'finalizado'].includes(kit.status)) {
      return { ja: true, mensagem: `Este KIT já foi recebido em ${this.fmt(kit.retornadoEm)} por ${kit.retornadoPor ?? '—'}.`, kit };
    }
    if (kit.status !== 'em_faccao') {
      throw new ConflictException(`Retorno sem saída: o kit ${kit.codigo} não está em facção (status: ${kit.status}).`);
    }

    // ===== Trava por NF de retorno: se o controle saiu com NF de REMESSA (facção com
    // CNPJ), o retorno EXIGE o nº da NF de retorno da industrialização. =====
    const remessaAberta = kit.controleFaccao
      ? await this.prisma.notaFiscal.findFirst({ where: { empresaId, tipo: 'remessa', controleFaccao: kit.controleFaccao, retornadaEm: null, status: { in: ['pendente', 'autorizada', 'simulada'] } } })
      : null;
    if (remessaAberta && !(dto.retornoNf ?? '').trim()) {
      throw new BadRequestException(`Este controle saiu com a NF de remessa ${remessaAberta.numero}. Informe o nº da NF de RETORNO da industrialização para dar entrada.`);
    }

    // ===== Retorno PARCIAL (por tamanho) =====
    // A oficina devolve parte do pacote e cobra só essa parte. O kit é desmembrado:
    // o que voltou dá entrada aqui; o saldo vira um kit novo, ainda em facção, no
    // mesmo controle — e só vira conta a pagar quando voltar.
    let parcial: { volta: Record<string, number>; fica: Record<string, number>; qtd: number; resto: number; codigoSaldo: string } | null = null;
    if (dto.grade && Object.keys(dto.grade).length) {
      const enviada: Record<string, number> = (kit.grade as Record<string, number> | null) ?? { [kit.tamanho]: kit.pecasTotal };
      const volta: Record<string, number> = {};
      for (const [t, q] of Object.entries(dto.grade)) {
        const n = Number(q);
        if (!Number.isInteger(n) || n < 0) throw new BadRequestException(`Tamanho ${t}: quantidade inválida (${q}).`);
        const levou = Number(enviada[t] ?? 0);
        if (n > levou) throw new BadRequestException(`Tamanho ${t}: voltaram ${n}, mas o kit ${kit.codigo} levou ${levou}.`);
        if (n > 0) volta[t] = n;
      }
      const fica: Record<string, number> = {};
      for (const [t, q] of Object.entries(enviada)) {
        const r = Number(q) - (volta[t] ?? 0);
        if (r > 0) fica[t] = r;
      }
      const soma = (g: Record<string, number>) => Object.values(g).reduce((s, v) => s + v, 0);
      const qtd = soma(volta);
      const resto = soma(fica);
      if (qtd === 0) throw new BadRequestException('Retorno parcial: informe ao menos uma peça que voltou.');
      if (resto > 0) {
        if (kit.jogos !== kit.pecasTotal) {
          throw new BadRequestException(`O kit ${kit.codigo} é de conjunto (${kit.jogos} jogos / ${kit.pecasTotal} peças): retorno parcial ainda não é aceito para ele.`);
        }
        parcial = { volta, fica, qtd, resto, codigoSaldo: await this.proximoCodigoKit(new Date()) };
      }
    }

    // ===== Conferência de faltas / anomalia =====
    const faltas = Math.max(0, Math.floor(Number(dto.qtdFaltas ?? 0)));
    const qtdRetornada = parcial ? parcial.qtd : (dto.qtd ?? kit.jogos);
    let ocReposicao: { numero: string; quantidade: number } | null = null;
    let autorizacaoPcp: string | null = null;

    if (faltas > 0) {
      const repor = dto.repor === true;
      if (repor) {
        // Gera OC de reposição para a facção (fornecedor). Facção do kit é o default.
        const fornecedorId = dto.fornecedorId ?? kit.faccaoId ?? undefined;
        if (!fornecedorId) {
          throw new BadRequestException('Reposição: informe o fornecedor/facção para gerar a OC (o kit não tem facção vinculada como fornecedor).');
        }
        const forn = await this.prisma.fornecedor.findUnique({ where: { id: fornecedorId } });
        if (!forn || forn.empresaId !== empresaId) throw new NotFoundException(`Fornecedor ${fornecedorId} não encontrado.`);
        const numero = await this.gerarNumeroOc();
        const descItem = [kit.modelo, kit.cor, kit.tamanho].filter(Boolean).join(' ') || kit.codigo;
        const valorUnit = Number(dto.valorUnit ?? 0);
        const oc = await this.prisma.ordemCompra.create({
          data: {
            numero, fornecedorId, descricao: `Reposição facção — ${descItem} (Kit ${kit.codigo})`,
            quantidade: faltas, unidade: 'PC', valor: Number((valorUnit * faltas).toFixed(2)), status: 'aguardando',
            motivo: `Faltas/anomalia no retorno da facção (kit ${kit.codigo}) · ${faltas} peça(s)`,
          },
        });
        ocReposicao = { numero: oc.numero, quantidade: faltas };
      } else {
        // NÃO repor: exige senha do PCP (perfil producao ou total).
        const senha = (dto.senhaPcp ?? '').trim();
        if (!senha) throw new BadRequestException('Há faltas e a reposição foi recusada: informe a senha do PCP para autorizar.');
        const pcpUsers = await this.prisma.usuario.findMany({
          where: { empresaId, ativo: true, acesso: { in: ['producao', 'total'] } },
          select: { usuario: true, senhaHash: true },
        });
        let ok = false;
        for (const u of pcpUsers) { if (await bcrypt.compare(senha, u.senhaHash)) { ok = true; autorizacaoPcp = u.usuario; break; } }
        if (!ok) throw new UnauthorizedException('Senha do PCP inválida. A dispensa de reposição precisa da autorização do PCP.');
      }
    }

    const detFaltas = faltas > 0
      ? ` · FALTAS: ${faltas}${ocReposicao ? ' · Reposição OC ' + ocReposicao.numero : autorizacaoPcp ? ' · Reposição DISPENSADA (PCP: ' + autorizacaoPcp + ')' : ''}`
      : ' · conferência OK (sem faltas)';

    const resumoGrade = (g: Record<string, number>) => Object.entries(g).map(([t, q]) => `${t} ${q}`).join(' · ');
    const { k: atualizado, contaPagar, saldo } = await this.prisma.$transaction(async (tx) => {
      // Parcial: o kit passa a ser SÓ a parte que voltou (grade/peças), e o saldo
      // nasce como kit novo em facção com os mesmos dados de rastreio.
      let saldo: { codigo: string; pecas: number; grade: Record<string, number> } | null = null;
      if (parcial) {
        const novo = await tx.kit.create({
          data: {
            empresaId, codigo: parcial.codigoSaldo, pedidoId: kit.pedidoId, opId: kit.opId, loteTecidoId: kit.loteTecidoId,
            clienteNome: kit.clienteNome, modelo: kit.modelo, variante: kit.variante, cor: kit.cor,
            tamanho: Object.keys(parcial.fica).join('·'), grade: parcial.fica, jogos: parcial.resto, pecasTotal: parcial.resto,
            ordemProducao: kit.ordemProducao, ordemCorte: kit.ordemCorte, enfesto: kit.enfesto, mesaCorte: kit.mesaCorte,
            operadorCorte: kit.operadorCorte, dataCorte: kit.dataCorte, faccaoId: kit.faccaoId, faccaoNome: kit.faccaoNome,
            caixa: kit.caixa, transportador: kit.transportador, remessaNfId: kit.remessaNfId, remessaNfNumero: kit.remessaNfNumero,
            controleFaccao: kit.controleFaccao, operacaoFaccao: kit.operacaoFaccao, loteTecidoNf: kit.loteTecidoNf,
            custoMaoObra: kit.custoMaoObra, status: 'em_faccao', expedidoEm: kit.expedidoEm, expedidoPor: kit.expedidoPor,
            obs: kit.obs, criadoPor: usuario,
          },
        });
        await tx.kitEvento.create({ data: { empresaId, kitId: novo.id, evento: 'criado', detalhe: `Saldo do kit ${kit.codigo} que ficou na facção (retorno parcial ${dto.retornoNf}): ${resumoGrade(parcial.fica)} = ${parcial.resto} peça(s)`, usuario, ip } });
        saldo = { codigo: novo.codigo, pecas: parcial.resto, grade: parcial.fica };
      }
      const k = await tx.kit.update({
        where: { id: kit.id },
        data: {
          status: 'retornado', retornadoEm: new Date(), retornadoPor: usuario, qtdRetornada, retornoNfNumero: dto.retornoNf, obs: dto.obs ?? kit.obs,
          ...(parcial ? { grade: parcial.volta, tamanho: Object.keys(parcial.volta).join('·'), jogos: parcial.qtd, pecasTotal: parcial.qtd } : {}),
        },
      });
      const detParcial = parcial && saldo ? ` · PARCIAL: voltou ${resumoGrade(parcial.volta)}; saldo ${parcial.resto} peça(s) segue na facção no kit ${saldo.codigo}` : '';
      await tx.kitEvento.create({ data: { empresaId, kitId: kit.id, evento: 'retornado', detalhe: `Retorno (${dto.retornoNf}) · Qtd: ${qtdRetornada}${detParcial}${detFaltas}${dto.obs ? ' · ' + dto.obs : ''}`, usuario, ip } });

      // Ao dar entrada, gera a CONTA A PAGAR da mão de obra do terceiro (interno não gera),
      // vinculada à OS/OP. Idempotente pela referência (não duplica ao reprocessar).
      let contaPagar: { referencia: string; valor: number } | null = null;
      const custoUnit = k.custoMaoObra != null ? Number(k.custoMaoObra) : 0;
      const ehInterno = (k.faccaoNome || '').toUpperCase() === 'PRODUÇÃO INTERNA' || !k.faccaoId;
      if (custoUnit > 0 && !ehInterno) {
        const ref = `Facção ${k.controleFaccao ?? '—'} · OP ${k.ordemProducao ?? '—'} · Kit ${k.codigo} · doc ${dto.retornoNf}`;
        const jaTem = await tx.contaPagar.findFirst({ where: { empresaId, referencia: ref } });
        if (!jaTem) {
          const venc = new Date(); venc.setDate(venc.getDate() + 30);
          const valor = Number((custoUnit * k.pecasTotal).toFixed(2));
          await tx.contaPagar.create({
            data: { empresaId, fornecedorId: k.faccaoId ?? undefined, categoria: 'Facção / Mão de obra', referencia: ref, vencimento: venc, valor, status: 'a_vencer' },
          });
          contaPagar = { referencia: ref, valor };
        }
      }
      return { k, contaPagar, saldo };
    }, { maxWait: 15_000, timeout: 30_000 });

    // Fecha a NF de remessa quando NÃO há mais kits do controle em facção (todos voltaram).
    if (remessaAberta && kit.controleFaccao) {
      const aindaFora = await this.prisma.kit.count({ where: { empresaId, controleFaccao: kit.controleFaccao, status: 'em_faccao' } });
      if (aindaFora === 0) {
        await this.prisma.notaFiscal.update({ where: { id: remessaAberta.id }, data: { retornoNf: (dto.retornoNf ?? '').trim() || remessaAberta.retornoNf, retornadaEm: new Date() } }).catch(() => undefined);
      }
    }

    const msg = faltas > 0
      ? (ocReposicao
        ? `Kit ${kit.codigo} retornado com ${faltas} falta(s). OC de reposição ${ocReposicao.numero} gerada.`
        : `Kit ${kit.codigo} retornado com ${faltas} falta(s). Reposição dispensada (autorizada pelo PCP: ${autorizacaoPcp}).`)
      : `Kit ${kit.codigo} retornado da facção — conferência OK.`;
    const msgSaldo = saldo ? ` Retorno parcial: ${saldo.pecas} peça(s) seguem na facção no kit ${saldo.codigo}.` : '';
    const msgFinal = (contaPagar ? `${msg} Conta a pagar gerada: R$ ${contaPagar.valor.toFixed(2)}.` : msg) + msgSaldo;
    return { ja: false, mensagem: msgFinal, kit: atualizado, faltas, ocReposicao, autorizacaoPcp, contaPagar, saldo };
  }

  /** Próximo número de OC (mesmo padrão do módulo de compras: OC-0001). */
  private async gerarNumeroOc(): Promise<string> {
    const existentes = await this.prisma.ordemCompra.findMany({ select: { numero: true } });
    return proximoSequencial('OC', existentes.map((o) => o.numero), { pad: 4, separador: '-' });
  }

  /** Avança para conferência ou finaliza (bipagem). */
  async avancar(dto: BiparKitDto, empresaId: number, alvo: 'em_conferencia' | 'finalizado', usuario: string, ip?: string) {
    const kit = await this.acharPorCodigo(dto.codigo, empresaId);
    if (kit.status === alvo) return { ja: true, mensagem: `Kit ${kit.codigo} já está em ${alvo}.`, kit };
    const permitido = alvo === 'em_conferencia' ? kit.status === 'retornado' : kit.status === 'em_conferencia' || kit.status === 'retornado';
    if (!permitido) throw new ConflictException(`Kit ${kit.codigo} não pode ir para ${alvo} (status: ${kit.status}).`);
    const k = await this.prisma.kit.update({ where: { id: kit.id }, data: { status: alvo } });
    await this.prisma.kitEvento.create({ data: { empresaId, kitId: kit.id, evento: alvo === 'em_conferencia' ? 'conferido' : 'finalizado', usuario, ip } });
    return { ja: false, mensagem: `Kit ${kit.codigo} → ${alvo}.`, kit: k };
  }

  /** Altera o lote do tecido de um kit (auditado). Bloqueado após a expedição. */
  async alterarLote(id: number, dto: AlterarLoteKitDto, empresaId: number, usuario: string, ip?: string) {
    const kit = await this.detalhe(id, empresaId);
    if (!['criado', 'em_corte', 'aguardando_expedicao'].includes(kit.status)) {
      throw new ConflictException('Não é permitido alterar o lote após a expedição do kit.');
    }
    const novo = await this.prisma.loteTecido.findUnique({ where: { id: dto.loteTecidoId } });
    if (!novo || novo.empresaId !== empresaId) throw new NotFoundException('Lote informado não encontrado.');
    const anterior = kit.lote?.codigoLote ?? '—';
    const k = await this.prisma.kit.update({ where: { id }, data: { loteTecidoId: dto.loteTecidoId } });
    await this.prisma.kitEvento.create({
      data: { empresaId, kitId: id, evento: 'lote_alterado', detalhe: `De ${anterior} para ${novo.codigoLote}. Motivo: ${dto.motivo}`, usuario, ip },
    });
    return k;
  }

  // ===================== CAIXAS =====================
  /** Atribui uma caixa de armazenamento a um conjunto de kits (do mesmo pedido). */
  async atribuirCaixa(dto: AtribuirCaixaDto, empresaId: number, usuario: string) {
    const kits = await this.prisma.kit.findMany({ where: { id: { in: dto.kitIds }, empresaId } });
    if (kits.length !== dto.kitIds.length) throw new NotFoundException('Um ou mais kits não foram encontrados.');
    const pedidos = new Set(kits.map((k) => k.pedidoId));
    if (pedidos.size > 1) throw new ConflictException('Uma caixa deve conter kits de um único pedido.');
    await this.prisma.$transaction(async (tx) => {
      await tx.kit.updateMany({ where: { id: { in: dto.kitIds } }, data: { caixa: dto.caixa.trim() } });
      for (const k of kits) await tx.kitEvento.create({ data: { empresaId, kitId: k.id, evento: 'caixa', detalhe: `Caixa ${dto.caixa}`, usuario } });
    }, { maxWait: 15_000, timeout: 30_000 });
    return { caixa: dto.caixa, kits: dto.kitIds.length };
  }

  /** Kits agrupados por caixa (para conferência física). */
  async porCaixa(empresaId: number) {
    const kits = await this.prisma.kit.findMany({ where: { empresaId, ...VIVOS, caixa: { not: null } }, orderBy: [{ caixa: 'asc' }, { tamanho: 'asc' }] });
    const map = new Map<string, typeof kits>();
    for (const k of kits) { const c = k.caixa as string; const arr = map.get(c) ?? []; arr.push(k); map.set(c, arr); }
    return [...map.entries()].map(([caixa, ks]) => ({
      caixa,
      pedidoId: ks[0].pedidoId,
      cliente: ks[0].clienteNome,
      totalKits: ks.length,
      pecas: ks.reduce((s, k) => s + k.pecasTotal, 0),
      tamanhos: ks.map((k) => descreverGrade(gradeDoKit(k))).join(' · '),
      kits: ks.map((k) => ({ id: k.id, codigo: k.codigo, tamanho: k.tamanho, grade: gradeDoKit(k), jogos: k.jogos, pecasTotal: k.pecasTotal, status: k.status })),
    }));
  }

  // ===================== DASHBOARD =====================
  async dashboard(empresaId: number) {
    const kits = await this.prisma.kit.findMany({ where: { empresaId, ...VIVOS }, select: { status: true, faccaoNome: true, retornadoEm: true, pecasTotal: true } });
    const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
    const porStatus: Record<string, number> = {};
    const porFaccao: Record<string, number> = {};
    let retornadosHoje = 0, pecas = 0;
    for (const k of kits) {
      porStatus[k.status] = (porStatus[k.status] ?? 0) + 1;
      if (k.faccaoNome && k.status === 'em_faccao') porFaccao[k.faccaoNome] = (porFaccao[k.faccaoNome] ?? 0) + 1;
      if (k.retornadoEm && new Date(k.retornadoEm) >= hoje) retornadosHoje++;
      pecas += k.pecasTotal;
    }
    return {
      totalKits: kits.length,
      pecas,
      aguardandoExpedicao: porStatus['aguardando_expedicao'] ?? 0,
      emFaccao: porStatus['em_faccao'] ?? 0,
      retornadosHoje,
      finalizados: porStatus['finalizado'] ?? 0,
      porStatus,
      porFaccao,
    };
  }

  // ===================== ETIQUETA ZEBRA (QR + Code128) =====================
  async etiqueta(id: number, empresaId: number) {
    const kit = await this.detalhe(id, empresaId);
    return { dados: this.dadosEtiqueta(kit), zpl: this.montarZpl(kit) };
  }

  private dadosEtiqueta(kit: Kit & { lote?: { codigoLote: string } | null }) {
    const grade = gradeDoKit(kit);
    return {
      codigo: kit.codigo,
      pedido: kit.pedidoId ? String(kit.pedidoId) : '—',
      cliente: kit.clienteNome ?? '—',
      modelo: kit.modelo ?? '—',
      cor: kit.cor ?? '—',
      tamanho: kit.tamanho,
      grade,
      gradeLinhas: linhasDaGrade(grade),
      gradeTexto: descreverGrade(grade),
      jogos: kit.jogos,
      pecas: kit.pecasTotal,
      lote: kit.lote?.codigoLote ?? '—',
      enfesto: kit.enfesto ?? '—',
      oc: kit.ordemCorte ?? '—',
      op: kit.ordemProducao ?? '—',
      destino: kit.faccaoNome ?? '—',
    };
  }

  /**
   * QR (JSON compacto) + Code128 do código do kit; etiqueta ~100x70mm @203dpi.
   *
   * Kit de um tamanho imprime como sempre imprimiu. Kit unificado imprime a
   * GRADE — é o que a oficina confere ao abrir o pacote, então tem de estar na
   * etiqueta, em letra grande, e não só no sistema.
   */
  private montarZpl(kit: Kit & { lote?: { codigoLote: string } | null }): string {
    const d = this.dadosEtiqueta(kit);
    const s = (v: string | number) => String(v).replace(/[\^~]/g, ' ').slice(0, 30);
    const qr = JSON.stringify({
      kit: kit.codigo, pedido: d.pedido, cliente: d.cliente, modelo: d.modelo,
      cor: d.cor, tam: d.tamanho, grade: d.grade, jogos: d.jogos, pecas: d.pecas,
      lote: d.lote, enfesto: d.enfesto, oc: d.oc, versao: '2',
    }).replace(/[\^~]/g, ' ');

    const unificado = d.gradeLinhas.length > 1;
    const linhas: string[] = [
      '^XA', '^CI28', '^PW800', '^LL560',
      '^CF0,30', '^FO20,18^FDGRUPO CHERKESIAN^FS',
      '^CF0,44', `^FO20,54^FD${s(kit.codigo)}^FS`,
      '^CF0,26',
      `^FO20,110^FDPedido: ${s(d.pedido)}  Cliente: ${s(d.cliente)}^FS`,
      `^FO20,144^FDModelo: ${s(d.modelo)}^FS`,
      `^FO20,178^FDCor: ${s(d.cor)}^FS`,
    ];

    let y = 212;
    if (unificado) {
      linhas.push('^CF0,32', `^FO20,${y}^FDGRADE  (${d.pecas} PECAS)^FS`);
      y += 38;
      // A grade sai em DUAS linhas no máximo: abaixo disso o texto desceria em
      // cima do código de barras, e aí o leitor não bipa o pacote.
      const partes = d.gradeLinhas.map((g) => `${g.tamanho}:${g.pecas}`);
      const MAX_LINHAS = 2;
      const porLinha = Math.min(7, Math.max(4, Math.ceil(partes.length / MAX_LINHAS)));
      const cabem = Math.min(partes.length, porLinha * MAX_LINHAS);
      linhas.push('^CF0,28');
      for (let i = 0; i < cabem; i += porLinha) {
        // 38 caracteres é o que cabe antes do QR, que começa em x=560.
        linhas.push(`^FO20,${y}^FD${partes.slice(i, i + porLinha).join('  ').replace(/[\^~]/g, ' ').slice(0, 38)}^FS`);
        y += 32;
      }
      if (partes.length > cabem) { linhas.push(`^FO20,${y}^FD+${partes.length - cabem} tamanho(s) - ver a OS^FS`); y += 32; }
      y += 6;
    } else {
      linhas.push('^CF0,40', `^FO20,${y}^FDTAMANHO ${s(d.tamanho)}  |  ${d.jogos} JOGOS / ${d.pecas} PECAS^FS`);
      y += 54;
    }

    linhas.push('^CF0,26');
    linhas.push(`^FO20,${y}^FDLote: ${s(d.lote)}  Enfesto: ${s(d.enfesto)}^FS`); y += 34;
    linhas.push(`^FO20,${y}^FDOC: ${s(d.oc)}  OP: ${s(d.op)}^FS`); y += 34;
    linhas.push(`^FO20,${y}^FDDESTINO: ${s(d.destino)}^FS`); y += 30;

    // O código de barras desce o quanto o texto precisar, mas nunca tanto que
    // ele (90 de altura + a legenda) caia para fora da etiqueta de 560.
    const yBarras = Math.min(440, Math.max(400, y + 12));
    linhas.push(
      // QR Code (grande) à direita
      `^FO560,110^BQN,2,6^FDLA,${qr}^FS`,
      // Code128 do código do kit na base
      `^FO20,${yBarras}^BY2^BCN,90,Y,N,N^FD${s(kit.codigo)}^FS`,
      '^XZ',
    );
    return linhas.join('\n');
  }

  // ===================== Helpers =====================
  private async proximoCodigoKit(agora: Date): Promise<string> {
    const ymd = agora.toISOString().slice(0, 10).replace(/-/g, '');
    const doDia = await this.prisma.kit.count({ where: { codigo: { startsWith: `KIT-${ymd}-` } } });
    return `KIT-${ymd}-${String(doDia + 1).padStart(6, '0')}`;
  }

  /** Peças AINDA NÃO enviadas da OP, por tamanho (base p/ a divisão entre facções). */
  async disponivelPorTamanho(opId: number, empresaId: number) {
    const op = await this.prisma.oP.findUnique({ where: { id: opId }, include: { pedido: { select: { empresaId: true } } } });
    if (!op || (op.empresaId ?? op.pedido?.empresaId) !== empresaId) throw new NotFoundException(`OP ${opId} não encontrada.`);
    const kits = (await this.prisma.kit.findMany({ where: { empresaId, opId, ...VIVOS } })).filter((k) => k.status !== 'unificado');
    const naoEnviados = kits.filter((k) => !k.controleFaccao && !['em_faccao', 'retornado', 'finalizado'].includes(k.status));
    const grade: Record<string, number> = somarGrades(naoEnviados.map((k) => gradeDoKit(k)));
    // Se ainda não há kits gerados, cai na grade planejada da OP.
    if (!kits.length) {
      const g = (op.gradeTamanhos as Record<string, number> | null) ?? {};
      for (const [t, q] of Object.entries(g)) grade[String(t).toUpperCase()] = Number(q) || 0;
    }
    const total = Object.values(grade).reduce((s, q) => s + q, 0);
    return { grade, total, temKits: kits.length > 0 };
  }

  /**
   * Separa o que vai para ESTA facção: pega os kits disponíveis até fechar a
   * quantidade pedida por tamanho. O que sobra continua na OP, disponível para
   * outra OS — se um kit só cobre parte do pedido, ele é partido em dois.
   *
   * Entende tanto o kit de um tamanho quanto o unificado (que tem grade).
   */
  private async alocarKitsPorGrade(pool: Kit[], gradePedida: Record<string, number>): Promise<Kit[]> {
    const disp = pool.filter((k) => !k.controleFaccao && !['em_faccao', 'retornado', 'finalizado', 'unificado'].includes(k.status));
    const pedido = normalizarGrade(gradePedida);
    if (!Object.keys(pedido).length) throw new BadRequestException('Informe a quantidade por tamanho a enviar para esta facção.');

    // Confere ANTES de mexer em qualquer kit: quebrar metade e falhar no meio
    // deixaria a OP picada sem ter enviado nada.
    const disponivel = somarGrades(disp.map((k) => gradeDoKit(k)));
    const { falta } = tirarDaGrade(disponivel, pedido);
    const faltando = Object.entries(falta);
    if (faltando.length) {
      const detalhe = faltando.map(([t, q]) => `${t}: pediu ${pedido[t]}, há ${disponivel[t] ?? 0} (faltam ${q})`).join(' · ');
      throw new BadRequestException(`Não há peça suficiente nesta OP para o que foi pedido. ${detalhe}.`);
    }

    const sel: Kit[] = [];
    let restante: Grade = { ...pedido };
    for (const k of disp) {
      if (!Object.keys(restante).length) break;
      const doKit = gradeDoKit(k);
      const { tirado } = tirarDaGrade(doKit, restante);
      if (!Object.keys(tirado).length) continue;
      const sobra = subtrairGrade(doKit, tirado);

      if (!Object.keys(sobra).length) {
        sel.push(k); // o kit inteiro vai
      } else {
        // Parte vai, parte fica: nasce um kit novo com o que sai e o original
        // fica com o que sobrou (continua disponível para a próxima OS).
        const novo = await this.prisma.kit.create({
          data: {
            empresaId: k.empresaId, pedidoId: k.pedidoId, opId: k.opId, loteTecidoId: k.loteTecidoId,
            codigo: await this.proximoCodigoKit(new Date()),
            clienteNome: k.clienteNome, modelo: k.modelo, variante: k.variante, cor: k.cor,
            tamanho: resumoTamanhos(tirado), grade: tirado,
            jogos: 0, pecasTotal: totalPecas(tirado),
            ordemProducao: k.ordemProducao, ordemCorte: k.ordemCorte, operacaoFaccao: k.operacaoFaccao,
            loteTecidoNf: k.loteTecidoNf, status: 'aguardando_expedicao',
          },
        });
        await this.prisma.kit.update({
          where: { id: k.id },
          data: { grade: sobra, tamanho: resumoTamanhos(sobra), pecasTotal: totalPecas(sobra) },
        });
        sel.push(novo);
      }
      restante = subtrairGrade(restante, tirado);
    }
    if (!sel.length) throw new BadRequestException('Informe a quantidade por tamanho a enviar para esta facção.');
    return sel;
  }

  /**
   * Junta numa só os kits que acabaram de ser separados para a MESMA facção.
   * É o mesmo princípio da unificação, aplicado no automático: a oficina recebe
   * um pacote com a grade, não três sacolas com a mesma etiqueta de destino.
   */
  private async unificarParaEnvio(kits: Kit[], empresaId: number, usuario: string, ip?: string): Promise<Kit[]> {
    if (kits.length < 2) return kits;
    if (motivoNaoUnifica(kits as unknown as KitParaUnir[])) return kits; // destino misto: deixa separado
    const { kit } = await this.unificar({ kitIds: kits.map((k) => k.id) }, empresaId, usuario, ip);
    const recarregado = await this.prisma.kit.findUnique({ where: { id: kit.id } });
    return recarregado ? [recarregado] : kits;
  }

  /** Extrai o código do kit de um input que pode ser o QR (JSON) ou o próprio código. */
  private extrairCodigo(input: string): string {
    const t = (input ?? '').trim();
    if (t.startsWith('{')) {
      try { return String(JSON.parse(t).kit ?? '').trim() || t; } catch { return t; }
    }
    return t;
  }

  private async acharPorCodigo(input: string, empresaId: number): Promise<Kit> {
    const codigo = this.extrairCodigo(input);
    const kit = await this.prisma.kit.findUnique({ where: { codigo } });
    if (!kit || kit.empresaId !== empresaId) throw new NotFoundException(`Kit "${codigo}" não encontrado.`);
    // Etiqueta antiga de um kit que foi unificado: segue para o pacote de verdade,
    // em vez de mandar a oficina embora com um "não encontrado".
    if (kit.unificadoEmId) {
      const destino = await this.prisma.kit.findUnique({ where: { id: kit.unificadoEmId } });
      if (destino && destino.empresaId === empresaId) return destino;
    }
    return kit;
  }

  private fmt(d?: Date | null): string {
    if (!d) return '—';
    return new Date(d).toLocaleString('pt-BR');
  }

  /**
   * Envio AUTOMATIZADO para facção externa (estamparia/bordado, costura, lavanderia…).
   * Numa ação: gera um CÓDIGO DE CONTROLE automático, cria/expede os kits da OP para a
   * facção e vincula o LOTE DO TECIDO — deixando o rastreio linear (uma operação puxa a
   * próxima) sem digitação manual. Idempotente por OP+facção.
   */
  async enviarFaccaoExterna(
    dto: { opId: number; faccaoId?: number; faccaoNome?: string; operacao: string; loteTecidoNf?: string; transportador?: string; interna?: boolean; custoMaoObra?: number; grade?: Record<string, number>; separarPorTamanho?: boolean },
    empresaId: number,
    usuario: string,
    ip?: string,
  ) {
    const op = await this.prisma.oP.findUnique({
      where: { id: dto.opId },
      include: { pedido: { select: { empresaId: true, numero: true, cliente: { select: { nome: true } } } } },
    });
    if (!op || (op.empresaId ?? op.pedido?.empresaId) !== empresaId) throw new NotFoundException(`OP ${dto.opId} não encontrada.`);
    const operacao = (dto.operacao ?? '').trim();
    if (!operacao) throw new BadRequestException('Informe a operação da facção (ex.: Estamparia/Bordado, Costura).');

    // Destino: PRODUÇÃO INTERNA (in-house) ou facção externa (fornecedor/nome avulso).
    const interna = !!dto.interna;
    let faccaoNome = dto.faccaoNome?.trim();
    if (interna) {
      faccaoNome = 'PRODUÇÃO INTERNA';
    } else {
      if (dto.faccaoId) {
        const f = await this.prisma.fornecedor.findUnique({ where: { id: dto.faccaoId } });
        if (!f || f.empresaId !== empresaId) throw new NotFoundException('Facção não encontrada.');
        faccaoNome = f.nome;
      }
      if (!faccaoNome) throw new BadRequestException('Informe a facção destino.');
    }

    // Kits da OP POR OPERAÇÃO: cada OS (Estamparia, Costura…) tem a sua própria leva,
    // p/ o mesmo OP poder ter várias OS ao mesmo tempo (estamparia E facção de costura).
    const operacaoNorm = operacao.toLowerCase();
    const todosKits = (await this.prisma.kit.findMany({ where: { empresaId, opId: op.id, ...VIVOS } })).filter((k) => k.status !== 'unificado');
    let kits = todosKits.filter((k) => (k.operacaoFaccao ?? '').trim().toLowerCase() === operacaoNorm);
    if (!kits.length) {
      // Adota kits ainda SEM operação (1ª OS da OP); senão gera uma nova leva p/ esta operação.
      const semOper = todosKits.filter((k) => !(k.operacaoFaccao ?? '').trim());
      if (semOper.length) {
        kits = semOper;
      } else {
        const criados = await this.criarDeOp(
          { opId: op.id, faccaoId: dto.faccaoId, faccaoNome, operacaoFaccao: operacao, separarPorTamanho: dto.separarPorTamanho } as CriarKitsDeOpDto,
          empresaId,
          usuario,
        );
        kits = criados.kits;
      }
    }

    // DIVISÃO POR QUANTIDADE POR TAMANHO: envia SÓ a parte pedida para esta facção;
    // o restante da OP fica disponível para outra OS/facção (quebra o kit se necessário).
    if (dto.grade && Object.keys(dto.grade).length) {
      kits = await this.alocarKitsPorGrade(kits as Kit[], dto.grade);
    }

    // Tudo isto vai para a MESMA oficina: um pacote só, uma etiqueta, uma bipada.
    if (!dto.separarPorTamanho) {
      kits = await this.unificarParaEnvio(kits as Kit[], empresaId, usuario, ip);
    }

    // Lote do tecido: NF informada → lote vinculado (LoteTecido) → lotes do romaneio da OP.
    let loteNf = dto.loteTecidoNf?.trim() || '';
    if (!loteNf) {
      const kitComLote = kits.find((k) => k.loteTecidoId);
      if (kitComLote?.loteTecidoId) {
        const lt = await this.prisma.loteTecido.findUnique({ where: { id: kitComLote.loteTecidoId } });
        if (lt) loteNf = lt.nfCompra ? `${lt.codigoLote} · NF ${lt.nfCompra}` : lt.codigoLote;
      }
    }
    if (!loteNf) {
      const rom = (op.romaneioMateriais as Array<{ lotes?: string[] }> | null) ?? [];
      const lotes = [...new Set(rom.flatMap((r) => r.lotes ?? []).filter(Boolean))];
      if (lotes.length) loteNf = lotes.join(', ');
    }

    // Código de controle automático (por envio).
    const agora = new Date();
    const controle = await this.gerarControleFaccao(agora);

    for (const k of kits) {
      const dataUpd: Record<string, unknown> = {
        faccaoNome,
        operacaoFaccao: operacao,
        controleFaccao: controle,
        loteTecidoNf: loteNf || k.loteTecidoNf,
        // Custo de mão de obra por peça (interno fica em branco/null).
        custoMaoObra: (!dto.interna && dto.custoMaoObra != null && dto.custoMaoObra > 0) ? dto.custoMaoObra : null,
      };
      if (interna) {
        // Operação INTERNA: registra controle/operação, mas NÃO expede como remessa
        // externa (não muda status p/ em_faccao, não exige NF de retorno).
      } else {
        dataUpd.faccaoId = dto.faccaoId ?? k.faccaoId;
        dataUpd.transportador = dto.transportador ?? k.transportador;
        dataUpd.remessaNfNumero = k.remessaNfNumero ?? controle;
        dataUpd.status = 'em_faccao';
        dataUpd.expedidoEm = agora;
        dataUpd.expedidoPor = usuario;
      }
      await this.prisma.kit.update({ where: { id: k.id }, data: dataUpd });
      await this.prisma.kitEvento.create({
        data: { empresaId, kitId: k.id, evento: interna ? 'operacao_interna' : 'expedido', detalhe: `${interna ? 'Operação INTERNA' : 'Facção externa: ' + faccaoNome} · ${operacao} · controle ${controle}${loteNf ? ' · lote ' + loteNf : ''}`, usuario, ip },
      });
    }

    // Código de barras Code128 do controle (para bipar no retorno).
    let barcode: string | null = null;
    try {
      const bc = await bwipjs.toBuffer({ bcid: 'code128', text: controle, scale: 3, height: 16, includetext: false, padding: 0 });
      barcode = 'data:image/png;base64,' + bc.toString('base64');
    } catch { /* fallback: só o texto do controle */ }

    return {
      controle,
      barcode,
      operacao,
      interna,
      faccao: faccaoNome,
      loteTecido: loteNf || null,
      op: op.numero,
      cliente: op.pedido?.cliente?.nome ?? null,
      total: kits.length,
      pecas: kits.reduce((s, k) => s + (k.pecasTotal || 0), 0),
      kits: kits.map((k) => ({ codigo: k.codigo, tamanho: k.tamanho, pecas: k.pecasTotal, cor: k.cor, grade: gradeDoKit(k), gradeTexto: descreverGrade(gradeDoKit(k)) })),
    };
  }

  /** Próximo número de OS (Ordem de Serviço) do dia — retorno sem NF (interno / sem CNPJ). */
  async proximoOs(): Promise<{ numero: string }> {
    return { numero: await this.proximoNumeroOs(new Date()) };
  }

  /**
   * Uma numeração só de OS por dia: a OS de ENVIO (controle da facção) e a OS
   * de RETORNO sem NF usam o mesmo formato OS-AAAAMMDD-NNNN. Cada uma olhava só
   * o seu campo e as duas davam o mesmo número (em 28/12/2026 a OS-20261228-0001
   * era ao mesmo tempo o envio das calças à Dina e o retorno de 51 delas).
   */
  private async proximoNumeroOs(agora: Date): Promise<string> {
    const ymd = agora.toISOString().slice(0, 10).replace(/-/g, '');
    const prefixo = `OS-${ymd}-`;
    const [envio, retorno] = await Promise.all([
      this.prisma.kit.findFirst({ where: { controleFaccao: { startsWith: prefixo } }, orderBy: { controleFaccao: 'desc' }, select: { controleFaccao: true } }),
      this.prisma.kit.findFirst({ where: { retornoNfNumero: { startsWith: prefixo } }, orderBy: { retornoNfNumero: 'desc' }, select: { retornoNfNumero: true } }),
    ]);
    const num = (s: string | null | undefined) => {
      const n = s ? Number(s.slice(prefixo.length)) : 0;
      return Number.isFinite(n) ? n : 0;
    };
    const n = Math.max(num(envio?.controleFaccao), num(retorno?.retornoNfNumero)) + 1;
    return `${prefixo}${String(n).padStart(4, '0')}`;
  }

  /** Lista os kits de um código de CONTROLE de facção (para bipar o lote inteiro). */
  async porControle(empresaId: number, controle: string) {
    const c = (controle ?? '').trim();
    const kits = await this.prisma.kit.findMany({ where: { empresaId, controleFaccao: c, ...VIVOS }, orderBy: { id: 'asc' } });
    return kits.map((k) => ({ codigo: k.codigo, tamanho: k.tamanho, grade: gradeDoKit(k), gradeTexto: descreverGrade(gradeDoKit(k)), pecasTotal: k.pecasTotal, status: k.status, faccaoNome: k.faccaoNome, operacaoFaccao: k.operacaoFaccao }));
  }

  /**
   * Ficha técnica + romaneio do kit (para a costureira/oficina): specs do produto,
   * BOM (materiais e consumo do tamanho) e a tabela de medidas daquele tamanho.
   */
  async fichaTecnica(empresaId: number, codigoRaw: string) {
    const kit = await this.acharPorCodigo(codigoRaw, empresaId);
    const op = kit.opId ? await this.prisma.oP.findUnique({ where: { id: kit.opId } }) : null;
    const produtoId = op?.produtoId ?? null;
    const produto = produtoId ? await this.prisma.produto.findUnique({ where: { id: produtoId } }) : null;
    const grade = gradeDoKit(kit);
    const tamanhos = linhasDaGrade(grade);
    const tam = tamanhos[0]?.tamanho ?? kit.tamanho;
    const bom = produtoId ? await this.prisma.consumo.findMany({ where: { produtoId }, include: { material: true } }) : [];
    // O consumo é POR TAMANHO: num pacote com M, G e GG o romaneio tem de somar
    // o consumo de cada um — média ou "o consumo do tamanho do kit" entregaria
    // pano a menos para a oficina.
    const bomLinhas = bom.map((b) => {
      const porTam = (b.porTamanho as Record<string, number> | null) || null;
      const consumoDe = (t: string) => (porTam && porTam[t] != null ? Number(porTam[t]) : Number(b.quantidade));
      const detalhe = tamanhos.map((x) => ({ tamanho: x.tamanho, pecas: x.pecas, consumoUnit: consumoDe(x.tamanho), total: Number((consumoDe(x.tamanho) * x.pecas).toFixed(3)) }));
      const total = Number(detalhe.reduce((s, d) => s + d.total, 0).toFixed(3));
      return {
        codigo: b.material?.codigo ?? '—',
        descricao: (b.material?.descricao ?? b.familia ?? '—').split(' · ')[0],
        consumoUnit: consumoDe(tam),
        unidade: b.unidade,
        total,
        porTamanho: detalhe,
      };
    });
    const medidas = produtoId ? await this.prisma.produtoMedida.findMany({ where: { produtoId }, orderBy: { ordem: 'asc' } }) : [];
    const medidasDe = (t: string) => medidas
      .map((m) => { const v = (m.valores as Record<string, string> | null) || {}; return { descricao: m.descricao, tolerancia: m.tolerancia, valor: v[t] ?? '' }; })
      .filter((m) => m.valor !== '');
    const medidasTam = medidasDe(tam);
    // Uma tabela de medidas por tamanho do pacote — a costureira precisa da do
    // tamanho que está cortando, não da do primeiro da lista.
    const medidasPorTamanho = tamanhos
      .map((x) => ({ tamanho: x.tamanho, pecas: x.pecas, linhas: medidasDe(x.tamanho) }))
      .filter((x) => x.linhas.length);
    const custoUnit = kit.custoMaoObra != null ? Number(kit.custoMaoObra) : null;
    const interno = (kit.faccaoNome || '').toUpperCase() === 'PRODUÇÃO INTERNA';
    return {
      kit: { codigo: kit.codigo, tamanho: kit.tamanho, grade, gradeLinhas: tamanhos, gradeTexto: descreverGrade(grade), unificado: tamanhos.length > 1, jogos: kit.jogos, pecas: kit.pecasTotal, cor: kit.cor, modelo: kit.modelo, cliente: kit.clienteNome, faccao: kit.faccaoNome, operacao: kit.operacaoFaccao, os: kit.controleFaccao, controle: kit.controleFaccao, op: kit.ordemProducao, lote: kit.loteTecidoNf, interno, custoMaoObraUnit: custoUnit, custoMaoObraTotal: custoUnit != null ? Number((custoUnit * kit.pecasTotal).toFixed(2)) : null },
      produto: produto ? { descricao: produto.descricao, tecido: produto.tecido, composicao: produto.composicao, modelagem: produto.modelagem, especificacoes: produto.especificacoes, ncm: produto.ncm } : null,
      bom: bomLinhas,
      medidas: medidasTam,
      medidasPorTamanho,
    };
  }

  /** Gera o próximo nº de OS/controle da facção do dia (OS-AAAAMMDD-NNNN). */
  private async gerarControleFaccao(agora: Date): Promise<string> {
    return this.proximoNumeroOs(agora);
  }
}
