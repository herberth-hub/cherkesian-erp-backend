import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Armario, Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { proximoSequencial } from '../common/utils/codigo.util';
import { AuthUser } from '../auth/auth.types';
import {
  AtualizarArmarioDto,
  AtualizarGavetaDto,
  CriarArmarioDto,
  CriarRetiradaDto,
  EventoDispositivoDto,
} from './dto/gaveteiro.dto';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const bwipjs = require('bwip-js') as { toBuffer: (opts: Record<string, unknown>) => Promise<Buffer> };

/** Quanto tempo a trava fica solta depois de um código válido. */
export const SEGUNDOS_ABERTA = 5;
/** Validade padrão do QR do romaneio. */
export const HORAS_PADRAO = 8;

/** sha256 do segredo. Código do QR e chave do armário nunca vão ao banco em claro. */
export function hashSegredo(s: string): string {
  return createHash('sha256').update(String(s ?? '').trim()).digest('hex');
}

/** Código do QR: 120 bits aleatórios. Adivinhar um código pendente é inviável. */
export function novoCodigoRetirada(): string {
  return 'GV1-' + randomBytes(15).toString('base64url');
}

export function novaChaveArmario(armarioId: number): string {
  return `ARM${armarioId}-` + randomBytes(24).toString('base64url');
}

type RetiradaParaValidar = {
  status: string;
  expiraEm: Date;
  gaveta: { armarioId: number; ativo: boolean };
};

/**
 * Por que o código NÃO abre — ou `null` se pode abrir. Função pura: é a regra
 * inteira do armário, testada sem banco.
 */
export function motivoRecusa(r: RetiradaParaValidar | null, armarioId: number, agora: Date): string | null {
  if (!r) return 'código não reconhecido';
  if (r.gaveta.armarioId !== armarioId) return 'código é de outro armário';
  if (r.status === 'aberta') return 'código já usado';
  if (r.status === 'cancelada') return 'retirada cancelada';
  if (r.status !== 'pendente') return 'retirada não está pendente';
  if (r.expiraEm.getTime() <= agora.getTime()) return 'código vencido';
  if (!r.gaveta.ativo) return 'gaveta desativada';
  return null;
}

/** Status que a tela mostra: pendente com o prazo vencido aparece como "vencida". */
export function statusVisivel(status: string, expiraEm: Date, agora: Date): string {
  return status === 'pendente' && expiraEm.getTime() <= agora.getTime() ? 'vencida' : status;
}

@Injectable()
export class GaveteiroService {
  constructor(private readonly prisma: PrismaService) {}

  // ===================== tela =====================

  /** Tudo o que a aba Gaveteiro mostra, numa ida só. */
  async painel(empresaId: number) {
    const [armarios, retiradas, eventos] = await Promise.all([
      this.prisma.armario.findMany({
        where: { empresaId },
        include: { gavetas: { orderBy: { numero: 'asc' } } },
        orderBy: { id: 'asc' },
      }),
      this.prisma.retiradaGaveta.findMany({ where: { empresaId }, orderBy: { id: 'desc' }, take: 80 }),
      this.prisma.eventoGaveta.findMany({ where: { empresaId }, orderBy: { id: 'desc' }, take: 40 }),
    ]);
    const matIds = [
      ...new Set(
        [...armarios.flatMap((a) => a.gavetas.map((g) => g.materialId)), ...retiradas.map((r) => r.materialId)]
          .filter((x): x is number => !!x),
      ),
    ];
    const mats = matIds.length
      ? await this.prisma.material.findMany({
          where: { empresaId, id: { in: matIds } },
          select: { id: true, codigo: true, descricao: true, unidade: true, saldo: true, cor: true },
        })
      : [];
    const matMap = new Map(mats.map((m) => [m.id, { ...m, saldo: Number(m.saldo) }]));
    const gavMap = new Map<number, { numero: number; armario: string; armarioId: number }>();
    for (const a of armarios) for (const g of a.gavetas) gavMap.set(g.id, { numero: g.numero, armario: a.nome, armarioId: a.id });
    const agora = new Date();
    return {
      segundosAberta: SEGUNDOS_ABERTA,
      horasPadrao: HORAS_PADRAO,
      armarios: armarios.map((a) => ({
        id: a.id,
        nome: a.nome,
        local: a.local,
        ativo: a.ativo,
        ultimoContato: a.ultimoContato,
        temChave: !!a.chaveHash,
        chavePrefixo: a.chavePrefixo,
        gavetas: a.gavetas.map((g) => ({
          id: g.id,
          numero: g.numero,
          descricao: g.descricao,
          ativo: g.ativo,
          materialId: g.materialId,
          material: g.materialId ? matMap.get(g.materialId) ?? null : null,
        })),
      })),
      retiradas: retiradas.map((r) => ({
        id: r.id,
        numero: r.numero,
        gavetaId: r.gavetaId,
        gaveta: gavMap.get(r.gavetaId) ?? null,
        material: r.materialId ? matMap.get(r.materialId) ?? null : null,
        quantidade: Number(r.quantidade),
        unidade: r.unidade,
        destino: r.destino,
        baixar: r.baixar,
        status: statusVisivel(r.status, r.expiraEm, agora),
        expiraEm: r.expiraEm,
        abertaEm: r.abertaEm,
        movimentoId: r.movimentoId,
        solicitadoPor: r.solicitadoPor,
        canceladoPor: r.canceladoPor,
        obs: r.obs,
        criadoEm: r.criadoEm,
      })),
      eventos: eventos.map((e) => ({
        ...e,
        gaveta: e.gavetaId ? gavMap.get(e.gavetaId)?.numero ?? null : null,
        armario: armarios.find((a) => a.id === e.armarioId)?.nome ?? null,
      })),
    };
  }

  // ===================== cadastro =====================

  async criarArmario(empresaId: number, dto: CriarArmarioDto) {
    const arm = await this.prisma.armario.create({
      data: {
        empresaId,
        nome: dto.nome.trim(),
        local: dto.local?.trim() || null,
        gavetas: { create: Array.from({ length: dto.gavetas }, (_, i) => ({ numero: i + 1 })) },
      },
    });
    return { id: arm.id };
  }

  async atualizarArmario(id: number, empresaId: number, dto: AtualizarArmarioDto) {
    const arm = await this.prisma.armario.findFirst({ where: { id, empresaId }, include: { gavetas: true } });
    if (!arm) throw new NotFoundException('Armário não encontrado.');
    await this.prisma.armario.update({
      where: { id },
      data: {
        ...(dto.nome !== undefined ? { nome: dto.nome.trim() } : {}),
        ...(dto.local !== undefined ? { local: dto.local.trim() || null } : {}),
        ...(dto.ativo !== undefined ? { ativo: dto.ativo } : {}),
      },
    });
    const atual = arm.gavetas.reduce((m, g) => Math.max(m, g.numero), 0);
    if (dto.gavetas !== undefined && dto.gavetas < atual) {
      throw new BadRequestException(
        `O armário já tem ${atual} gaveta(s). Para tirar uma de uso, desative a gaveta — ela guarda o histórico de retiradas.`,
      );
    }
    if (dto.gavetas && dto.gavetas > atual) {
      await this.prisma.gaveta.createMany({
        data: Array.from({ length: dto.gavetas - atual }, (_, i) => ({ armarioId: id, numero: atual + i + 1 })),
        skipDuplicates: true,
      });
    }
    return { ok: true };
  }

  /**
   * Gera (ou troca) a chave do armário. Só o administrador. A chave aparece
   * UMA vez nesta resposta: o banco guarda só o hash. Trocar a chave desliga
   * o armário até a nova ser gravada na placa.
   */
  async gerarChave(id: number, user: AuthUser) {
    if (user.acesso !== 'total') throw new ForbiddenException('Só o administrador gera a chave do armário.');
    const arm = await this.prisma.armario.findFirst({ where: { id, empresaId: user.empresaId } });
    if (!arm) throw new NotFoundException('Armário não encontrado.');
    const chave = novaChaveArmario(arm.id);
    await this.prisma.armario.update({
      where: { id },
      data: { chaveHash: hashSegredo(chave), chavePrefixo: chave.slice(0, 10) },
    });
    return { chave, aviso: 'Anote agora: a chave não aparece de novo. Ela vai gravada na placa do armário.' };
  }

  async atualizarGaveta(id: number, empresaId: number, dto: AtualizarGavetaDto) {
    const g = await this.prisma.gaveta.findUnique({ where: { id }, include: { armario: true } });
    if (!g || g.armario.empresaId !== empresaId) throw new NotFoundException('Gaveta não encontrada.');
    if (dto.materialId) {
      const m = await this.prisma.material.findFirst({ where: { id: dto.materialId, empresaId }, select: { id: true } });
      if (!m) throw new BadRequestException('Material não encontrado.');
    }
    await this.prisma.gaveta.update({
      where: { id },
      data: {
        ...(dto.materialId !== undefined ? { materialId: dto.materialId || null } : {}),
        ...(dto.descricao !== undefined ? { descricao: (dto.descricao ?? '').trim() || null } : {}),
        ...(dto.ativo !== undefined ? { ativo: dto.ativo } : {}),
      },
    });
    return { ok: true };
  }

  // ===================== retirada =====================

  async criarRetirada(empresaId: number, usuario: string, dto: CriarRetiradaDto) {
    const g = await this.prisma.gaveta.findUnique({ where: { id: dto.gavetaId }, include: { armario: true } });
    if (!g || g.armario.empresaId !== empresaId) throw new NotFoundException('Gaveta não encontrada.');
    if (!g.armario.ativo) throw new BadRequestException('Armário desativado.');
    if (!g.ativo) throw new BadRequestException('Gaveta desativada.');
    const baixar = dto.baixar !== false;
    const material = g.materialId
      ? await this.prisma.material.findFirst({ where: { id: g.materialId, empresaId } })
      : null;
    if (baixar && !material) {
      throw new BadRequestException(
        'Esta gaveta não tem aviamento cadastrado. Cadastre o aviamento da gaveta ou desmarque "dar baixa no estoque".',
      );
    }
    const qtd = Number(dto.quantidade);
    if (baixar && material && Number(material.saldo) < qtd) {
      throw new BadRequestException(
        `Saldo insuficiente: o ERP tem ${Number(material.saldo)} ${material.unidade} de ${material.codigo}, a retirada pede ${qtd}.`,
      );
    }
    const ultimos = await this.prisma.retiradaGaveta.findMany({
      where: { empresaId },
      select: { numero: true },
      orderBy: { id: 'desc' },
      take: 50,
    });
    const numero = proximoSequencial('RTG', ultimos.map((r) => r.numero), { pad: 4, separador: '-' });
    const codigo = novoCodigoRetirada();
    const horas = dto.horas ?? HORAS_PADRAO;
    const r = await this.prisma.retiradaGaveta.create({
      data: {
        empresaId,
        numero,
        gavetaId: g.id,
        materialId: material?.id ?? null,
        quantidade: new Prisma.Decimal(qtd.toFixed(3)),
        unidade: material?.unidade ?? 'un',
        destino: dto.destino?.trim() || null,
        baixar,
        codigoHash: hashSegredo(codigo),
        expiraEm: new Date(Date.now() + horas * 3600_000),
        solicitadoPor: usuario,
      },
    });
    return this.romaneio(r.id, empresaId, codigo);
  }

  /**
   * Novo QR para uma retirada ainda pendente (papel perdido ou vencido). O
   * código antigo deixa de valer na hora — o banco só guarda o hash do novo.
   */
  async reimprimir(id: number, empresaId: number, horas?: number) {
    const r = await this.prisma.retiradaGaveta.findFirst({ where: { id, empresaId } });
    if (!r) throw new NotFoundException('Retirada não encontrada.');
    if (r.status !== 'pendente') throw new BadRequestException(`A retirada ${r.numero} já está ${r.status}.`);
    const codigo = novoCodigoRetirada();
    await this.prisma.retiradaGaveta.update({
      where: { id },
      data: { codigoHash: hashSegredo(codigo), expiraEm: new Date(Date.now() + (horas ?? HORAS_PADRAO) * 3600_000) },
    });
    return this.romaneio(id, empresaId, codigo);
  }

  async cancelar(id: number, empresaId: number, usuario: string) {
    const ok = await this.prisma.retiradaGaveta.updateMany({
      where: { id, empresaId, status: 'pendente' },
      data: { status: 'cancelada', canceladoPor: usuario },
    });
    if (ok.count !== 1) throw new BadRequestException('Só dá para cancelar retirada pendente.');
    return { ok: true };
  }

  /** Dados do romaneio impresso, com o QR. Só existe na hora em que o código nasce. */
  private async romaneio(id: number, empresaId: number, codigo: string) {
    const r = await this.prisma.retiradaGaveta.findFirstOrThrow({ where: { id, empresaId } });
    const g = await this.prisma.gaveta.findUniqueOrThrow({ where: { id: r.gavetaId }, include: { armario: true } });
    const m = r.materialId
      ? await this.prisma.material.findUnique({ where: { id: r.materialId }, select: { codigo: true, descricao: true, cor: true } })
      : null;
    const qr = await bwipjs.toBuffer({ bcid: 'qrcode', text: codigo, scale: 6, padding: 0 });
    return {
      id: r.id,
      numero: r.numero,
      armario: g.armario.nome,
      local: g.armario.local,
      gaveta: g.numero,
      gavetaDescricao: g.descricao,
      material: m,
      quantidade: Number(r.quantidade),
      unidade: r.unidade,
      destino: r.destino,
      baixar: r.baixar,
      expiraEm: r.expiraEm,
      solicitadoPor: r.solicitadoPor,
      criadoEm: r.criadoEm,
      codigo,
      qr: 'data:image/png;base64,' + qr.toString('base64'),
    };
  }

  // ===================== armário (dispositivo) =====================

  private async armarioPelaChave(chave: string | undefined) {
    if (!chave || chave.length < 20) throw new UnauthorizedException('Chave do armário ausente.');
    const arm = await this.prisma.armario.findUnique({ where: { chaveHash: hashSegredo(chave) } });
    if (!arm || !arm.ativo) throw new UnauthorizedException('Armário não reconhecido.');
    await this.prisma.armario.update({ where: { id: arm.id }, data: { ultimoContato: new Date() } });
    return arm;
  }

  /** O armário bipou um romaneio: abre a gaveta ou diz por que não. */
  async validarDispositivo(chave: string | undefined, codigo: string, ip?: string) {
    const arm = await this.armarioPelaChave(chave);
    return this.consumir(arm, codigo, { ip });
  }

  /** Sensor da gaveta ou sinal de vida da placa. */
  async eventoDispositivo(chave: string | undefined, dto: EventoDispositivoDto, ip?: string) {
    const arm = await this.armarioPelaChave(chave);
    if (dto.tipo !== 'ping') {
      const g = dto.gaveta
        ? await this.prisma.gaveta.findUnique({ where: { armarioId_numero: { armarioId: arm.id, numero: dto.gaveta } } })
        : null;
      await this.registrarEvento(arm, { gavetaId: g?.id, tipo: dto.tipo, ip });
    }
    return { ok: true, agora: new Date() };
  }

  /**
   * Leitura feita no próprio ERP, sem o armário: teste antes de a placa existir
   * e saída de emergência (gaveta aberta na chave). Faz tudo o que o armário
   * faria — queima o código, registra e dá a baixa — e marca quem fez.
   */
  async simular(armarioId: number, empresaId: number, codigo: string, usuario: string) {
    const arm = await this.prisma.armario.findFirst({ where: { id: armarioId, empresaId } });
    if (!arm) throw new NotFoundException('Armário não encontrado.');
    return this.consumir(arm, codigo, { usuario });
  }

  private async consumir(arm: Armario, codigo: string, via: { ip?: string; usuario?: string }) {
    const cod = String(codigo ?? '').trim();
    const achada = cod
      ? await this.prisma.retiradaGaveta.findUnique({ where: { codigoHash: hashSegredo(cod) } })
      : null;
    const r = achada && achada.empresaId === arm.empresaId ? achada : null;
    const gav = r ? await this.prisma.gaveta.findUnique({ where: { id: r.gavetaId } }) : null;
    const origem = via.usuario ? `leitura simulada no ERP por ${via.usuario}` : null;
    const motivo = motivoRecusa(r && gav ? { status: r.status, expiraEm: r.expiraEm, gaveta: gav } : null, arm.id, new Date());
    if (motivo || !r || !gav) {
      const m = motivo ?? 'código não reconhecido';
      await this.registrarEvento(arm, { gavetaId: gav?.id, retiradaId: r?.id, tipo: 'recusa', motivo: origem ? `${m} · ${origem}` : m, ip: via.ip });
      return { recusado: m };
    }
    // Queima o código de forma atômica: dois bipes ao mesmo tempo só abrem uma vez.
    const ok = await this.prisma.retiradaGaveta.updateMany({
      where: { id: r.id, status: 'pendente' },
      data: { status: 'aberta', abertaEm: new Date() },
    });
    if (ok.count !== 1) {
      await this.registrarEvento(arm, { gavetaId: gav.id, retiradaId: r.id, tipo: 'recusa', motivo: 'código já usado', ip: via.ip });
      return { recusado: 'código já usado' };
    }
    const baixa = await this.darBaixa(r);
    await this.registrarEvento(arm, {
      gavetaId: gav.id,
      retiradaId: r.id,
      tipo: 'abertura',
      motivo: [origem, baixa.aviso].filter(Boolean).join(' · ') || null,
      ip: via.ip,
    });
    return {
      abrir: gav.numero,
      segundos: SEGUNDOS_ABERTA,
      retirada: r.numero,
      ...(baixa.movimentoId ? { movimentoId: baixa.movimentoId } : {}),
      ...(baixa.aviso ? { aviso: baixa.aviso } : {}),
    };
  }

  /**
   * Saída do aviamento pela quantidade do romaneio. O decremento só acontece se
   * o saldo cobre — a gaveta já abriu (a peça física está saindo), então a falta
   * de saldo vira aviso para conferir o estoque, nunca saldo negativo.
   */
  private async darBaixa(r: { id: number; empresaId: number; materialId: number | null; quantidade: Prisma.Decimal; baixar: boolean; numero: string; destino: string | null; solicitadoPor: string | null }) {
    if (!r.baixar || !r.materialId) return {} as { movimentoId?: number; aviso?: string };
    const qtd = new Prisma.Decimal(Number(r.quantidade).toFixed(3));
    const dec = await this.prisma.material.updateMany({
      where: { id: r.materialId, empresaId: r.empresaId, saldo: { gte: qtd } },
      data: { saldo: { decrement: qtd } },
    });
    if (dec.count !== 1) {
      const aviso = 'baixa NÃO feita: o saldo do ERP é menor que a retirada — conferir o estoque deste aviamento';
      await this.prisma.retiradaGaveta.update({ where: { id: r.id }, data: { obs: aviso } });
      return { aviso };
    }
    const mat = await this.prisma.material.findUniqueOrThrow({ where: { id: r.materialId }, select: { saldo: true, unidade: true } });
    const mov = await this.prisma.movimentoMaterial.create({
      data: {
        empresaId: r.empresaId,
        materialId: r.materialId,
        tipo: 'saida',
        quantidade: qtd,
        unidade: mat.unidade || 'un',
        saldoApos: mat.saldo,
        origem: 'gaveteiro',
        documento: r.numero,
        obs: 'Retirada pelo gaveteiro' + (r.destino ? ' · ' + r.destino : ''),
        criadoPor: r.solicitadoPor,
      },
    });
    await this.prisma.retiradaGaveta.update({ where: { id: r.id }, data: { movimentoId: mov.id } });
    return { movimentoId: mov.id };
  }

  private async registrarEvento(
    arm: Armario,
    e: { gavetaId?: number | null; retiradaId?: number | null; tipo: string; motivo?: string | null; ip?: string },
  ) {
    await this.prisma.eventoGaveta
      .create({
        data: {
          empresaId: arm.empresaId,
          armarioId: arm.id,
          gavetaId: e.gavetaId ?? null,
          retiradaId: e.retiradaId ?? null,
          tipo: e.tipo,
          motivo: e.motivo ? e.motivo.slice(0, 300) : null,
          ip: e.ip ?? null,
        },
      })
      .catch(() => undefined);
  }
}
