import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { criteriosCriticos, ehPedidoDeMarketplace, htmlDoConvite, identificarEntrega, resumir, textoDoConvite, validarResposta } from './posvenda.regras';

const DIA = 86_400_000;
const emailValido = (e?: string | null) => !!e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
/** O token da pesquisa é randomBytes(18) em base64url = 24 caracteres. Fora disso nem vai ao banco. */
const tokenValido = (t?: string | null) => !!t && /^[A-Za-z0-9_-]{24}$/.test(t);

/**
 * PÓS-VENDA — pesquisa de satisfação por ENTREGA.
 *
 * O sistema identifica sozinho que o cliente recebeu (canhoto assinado ou N dias
 * após a saída), abre uma pesquisa com link público e — se o envio automático
 * estiver LIGADO — manda o convite por e-mail. Desligado (padrão), as entregas
 * aparecem na tela e o envio é feito por quem opera o pós-venda.
 *
 * Neon é pooled: nada de transação longa aqui. Lê fora, grava em lote
 * (createMany) e um update por e-mail enviado.
 */
@Injectable()
export class PosVendaService implements OnModuleInit {
  private readonly logger = new Logger(PosVendaService.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly config: ConfigService,
  ) {}

  // ===== Agendador leve (mesmo molde da régua de cobrança): confere a cada 30 min =====
  onModuleInit() {
    this.timer = setInterval(() => this.tick().catch((e) => this.logger.error(String(e))), 30 * 60 * 1000);
    if (this.timer.unref) this.timer.unref();
  }

  private async tick() {
    // Só empresas que já abriram a tela têm config — antes disso nada roda.
    const configs = await this.prisma.posVendaConfig.findMany();
    const agora = new Date();
    const hojeKey = agora.toISOString().slice(0, 10);
    const minutos = agora.getHours() * 60 + agora.getMinutes();
    for (const cfg of configs) {
      await this.identificar(cfg.empresaId).catch((e) => this.logger.error(String(e)));
      if (!cfg.automatico) continue;
      const [h, m] = (cfg.horario || '09:00').split(':').map(Number);
      const jaRodou = cfg.ultimoRunEm && cfg.ultimoRunEm.toISOString().slice(0, 10) === hojeKey;
      if (jaRodou || minutos < (h || 0) * 60 + (m || 0)) continue;
      const r = await this.enviar(cfg.empresaId, undefined).catch((e) => { this.logger.error(String(e)); return null; });
      await this.prisma.posVendaConfig.update({ where: { id: cfg.id }, data: { ultimoRunEm: agora } });
      if (r) this.logger.log(`Pós-venda automático (empresa ${cfg.empresaId}): ${r.enviadas} convite(s), ${r.agrupadas} agrupada(s), ${r.falhas} falha(s).`);
    }
  }

  // ------------------------------------------------------------------ config

  async getConfig(empresaId: number) {
    const existente = await this.prisma.posVendaConfig.findUnique({ where: { empresaId } });
    if (existente) return existente;
    // Primeira abertura: traz as entregas dos últimos 30 dias para a tela não
    // nascer vazia. Nada é ENVIADO por isso — o automático nasce desligado.
    return this.prisma.posVendaConfig.create({ data: { empresaId, desde: new Date(Date.now() - 30 * DIA) } });
  }

  async saveConfig(empresaId: number, dto: { automatico?: boolean; diasAposSaida?: number; intervaloDias?: number; horario?: string; copiaPara?: string }) {
    await this.getConfig(empresaId);
    const copia = dto.copiaPara === undefined ? undefined : (dto.copiaPara.trim() || null);
    if (copia && !copia.split(/[,;]\s*/).every((e) => emailValido(e))) throw new BadRequestException('E-mail de cópia inválido.');
    return this.prisma.posVendaConfig.update({
      where: { empresaId },
      data: {
        ...(dto.automatico !== undefined ? { automatico: dto.automatico } : {}),
        ...(dto.diasAposSaida !== undefined ? { diasAposSaida: dto.diasAposSaida } : {}),
        ...(dto.intervaloDias !== undefined ? { intervaloDias: dto.intervaloDias } : {}),
        ...(dto.horario !== undefined ? { horario: dto.horario } : {}),
        ...(copia !== undefined ? { copiaPara: copia } : {}),
      },
    });
  }

  // ------------------------------------------------ identificação da entrega

  /**
   * Varre as expedições despachadas e ABRE a pesquisa das que o cliente já
   * recebeu. Idempotente (expedicaoId é único). Não envia nada.
   */
  async identificar(empresaId: number): Promise<{ novas: number }> {
    const cfg = await this.getConfig(empresaId);
    const clientes = await this.prisma.cliente.findMany({ where: { empresaId }, select: { id: true, email: true } });
    if (!clientes.length) return { novas: 0 };
    const emailDoCliente = new Map(clientes.map((c) => [c.id, c.email]));
    const exps = await this.prisma.expedicao.findMany({
      where: {
        conferenciaStatus: 'despachado',
        clienteId: { in: clientes.map((c) => c.id) },
        OR: [{ dataSaida: { gte: cfg.desde } }, { canhotoEm: { gte: cfg.desde } }],
      },
      select: { id: true, pedidoId: true, clienteId: true, dataSaida: true, canhotoEm: true, conferenciaStatus: true },
    });
    if (!exps.length) return { novas: 0 };
    const ja = new Set((await this.prisma.pesquisaSatisfacao.findMany({ where: { expedicaoId: { in: exps.map((e) => e.id) } }, select: { expedicaoId: true } })).map((p) => p.expedicaoId));
    const candidatas = exps.filter((e) => !ja.has(e.id));
    if (!candidatas.length) return { novas: 0 };

    const pedidoIds = [...new Set(candidatas.map((e) => e.pedidoId).filter((x): x is number => !!x))];
    const pedidos = pedidoIds.length
      ? await this.prisma.pedido.findMany({ where: { id: { in: pedidoIds } }, select: { id: true, obs: true, clienteUnidadeId: true } })
      : [];
    const pedidoPorId = new Map(pedidos.map((p) => [p.id, p]));
    const unidadeIds = [...new Set(pedidos.map((p) => p.clienteUnidadeId).filter((x): x is number => !!x))];
    const unidades = unidadeIds.length ? await this.prisma.clienteUnidade.findMany({ where: { id: { in: unidadeIds } }, select: { id: true, email: true } }) : [];
    const emailDaUnidade = new Map(unidades.map((u) => [u.id, u.email]));

    const agora = new Date();
    const novas: Array<{ empresaId: number; expedicaoId: number; pedidoId: number | null; clienteId: number; token: string; status: string; entregueEm: Date; entregaOrigem: string; emailDestino: string | null }> = [];
    for (const e of candidatas) {
      const ped = e.pedidoId ? pedidoPorId.get(e.pedidoId) : undefined;
      // Marketplace: o comprador fala pelo canal do marketplace — não recebe e-mail nosso.
      if (ehPedidoDeMarketplace(ped?.obs)) continue;
      const ent = identificarEntrega(e, agora, cfg.diasAposSaida);
      if (!ent) continue;
      const cru = (ped?.clienteUnidadeId ? emailDaUnidade.get(ped.clienteUnidadeId) : null) || emailDoCliente.get(e.clienteId) || null;
      const emailDestino = emailValido(cru) ? (cru as string).trim() : null;
      novas.push({
        empresaId, expedicaoId: e.id, pedidoId: e.pedidoId ?? null, clienteId: e.clienteId,
        token: randomBytes(18).toString('base64url'),
        status: emailDestino ? 'pendente' : 'sem_contato',
        entregueEm: ent.entregueEm, entregaOrigem: ent.origem, emailDestino,
      });
    }
    if (!novas.length) return { novas: 0 };
    const r = await this.prisma.pesquisaSatisfacao.createMany({ data: novas, skipDuplicates: true });
    return { novas: r.count };
  }

  /** Confirmação MANUAL de entrega (o cliente avisou que recebeu, antes do canhoto/prazo). */
  async marcarEntregue(empresaId: number, expedicaoId: number, usuario: string) {
    const exp = await this.prisma.expedicao.findUnique({ where: { id: expedicaoId }, select: { id: true, numero: true, pedidoId: true, clienteId: true, conferenciaStatus: true } });
    const cliente = exp ? await this.prisma.cliente.findUnique({ where: { id: exp.clienteId }, select: { empresaId: true, email: true } }) : null;
    if (!exp || !cliente || cliente.empresaId !== empresaId) throw new NotFoundException(`Expedição ${expedicaoId} não encontrada.`);
    if (exp.conferenciaStatus !== 'despachado') throw new ConflictException(`A expedição ${exp.numero} ainda não foi despachada — não há entrega a confirmar.`);
    if (await this.prisma.pesquisaSatisfacao.findUnique({ where: { expedicaoId } })) throw new ConflictException(`A entrega da expedição ${exp.numero} já está no pós-venda.`);
    const ped = exp.pedidoId ? await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, select: { clienteUnidadeId: true } }) : null;
    const uni = ped?.clienteUnidadeId ? await this.prisma.clienteUnidade.findUnique({ where: { id: ped.clienteUnidadeId }, select: { email: true } }) : null;
    const cru = uni?.email || cliente.email;
    const emailDestino = emailValido(cru) ? (cru as string).trim() : null;
    const criada = await this.prisma.pesquisaSatisfacao.create({
      data: {
        empresaId, expedicaoId, pedidoId: exp.pedidoId ?? null, clienteId: exp.clienteId,
        token: randomBytes(18).toString('base64url'), status: emailDestino ? 'pendente' : 'sem_contato',
        entregueEm: new Date(), entregaOrigem: 'manual', emailDestino,
      },
    });
    this.logger.log(`Entrega da ${exp.numero} confirmada manualmente por ${usuario}.`);
    return criada;
  }

  // -------------------------------------------------------------------- tela

  private baseUrl(): string {
    return (this.config.get<string>('PORTAL_URL') || 'https://portal.hcqualitycorp.com.br').replace(/\/+$/, '');
  }

  private linkDaPesquisa(token: string): string {
    return `${this.baseUrl()}/pesquisa.html?t=${encodeURIComponent(token)}`;
  }

  /** Imagem 1×1 do convite: quando o leitor de e-mail a baixa, o ERP sabe que o e-mail foi aberto. */
  private pixelDaPesquisa(token: string): string {
    return `${this.baseUrl()}/api/v1/pesquisa/${encodeURIComponent(token)}/a.gif`;
  }

  async painel(empresaId: number) {
    await this.identificar(empresaId);
    const cfg = await this.getConfig(empresaId);
    const pesquisas = await this.prisma.pesquisaSatisfacao.findMany({ where: { empresaId }, orderBy: { entregueEm: 'desc' }, take: 500 });

    // Despachadas que ainda NÃO contam como entregues (sem canhoto e dentro do prazo).
    const clienteIdsEmpresa = (await this.prisma.cliente.findMany({ where: { empresaId }, select: { id: true } })).map((c) => c.id);
    const despachadas = await this.prisma.expedicao.findMany({
      where: { conferenciaStatus: 'despachado', canhotoEm: null, dataSaida: { gte: cfg.desde }, clienteId: { in: clienteIdsEmpresa } },
      select: { id: true, numero: true, pedidoId: true, clienteId: true, dataSaida: true, nf: true, transportadora: true },
      orderBy: { dataSaida: 'desc' },
      take: 200,
    });
    const comPesquisa = new Set(pesquisas.map((p) => p.expedicaoId));
    const emTransito = despachadas.filter((e) => !comPesquisa.has(e.id));

    const expIds = pesquisas.map((p) => p.expedicaoId);
    const exps = expIds.length ? await this.prisma.expedicao.findMany({ where: { id: { in: expIds } }, select: { id: true, numero: true, nf: true, transportadora: true, pecas: true } }) : [];
    const pedidoIds = [...new Set([...pesquisas.map((p) => p.pedidoId), ...emTransito.map((e) => e.pedidoId)].filter((x): x is number => !!x))];
    const pedidos = pedidoIds.length ? await this.prisma.pedido.findMany({ where: { id: { in: pedidoIds } }, select: { id: true, numero: true, obs: true } }) : [];
    const cliIds = [...new Set([...pesquisas.map((p) => p.clienteId), ...emTransito.map((e) => e.clienteId)])];
    const clientes = cliIds.length ? await this.prisma.cliente.findMany({ where: { id: { in: cliIds } }, select: { id: true, nome: true, fantasia: true, telefone: true, contato: true } }) : [];
    const expPorId = new Map(exps.map((e) => [e.id, e]));
    const pedPorId = new Map(pedidos.map((p) => [p.id, p]));
    const cliPorId = new Map(clientes.map((c) => [c.id, c]));

    return {
      config: cfg,
      emailConfigurado: this.email.configurado,
      resumo: resumir(pesquisas),
      pesquisas: pesquisas.map((p) => {
        const c = cliPorId.get(p.clienteId);
        const e = expPorId.get(p.expedicaoId);
        return {
          ...p,
          respondeuIp: undefined,
          cliente: c ? (c.fantasia || c.nome) : `#${p.clienteId}`,
          clienteTelefone: c?.telefone ?? null,
          pedido: p.pedidoId ? pedPorId.get(p.pedidoId)?.numero ?? null : null,
          expedicao: e?.numero ?? null,
          nf: e?.nf ?? null,
          pecas: e?.pecas ?? null,
          criticos: p.status === 'respondida' ? criteriosCriticos(p) : [],
          link: this.linkDaPesquisa(p.token),
        };
      }),
      emTransito: emTransito
        .filter((e) => !ehPedidoDeMarketplace(e.pedidoId ? pedPorId.get(e.pedidoId)?.obs : null))
        .map((e) => {
          const c = cliPorId.get(e.clienteId);
          return {
            expedicaoId: e.id, expedicao: e.numero, nf: e.nf, transportadora: e.transportadora,
            cliente: c ? (c.fantasia || c.nome) : `#${e.clienteId}`,
            pedido: e.pedidoId ? pedPorId.get(e.pedidoId)?.numero ?? null : null,
            dataSaida: e.dataSaida,
            contaComoEntregueEm: e.dataSaida ? new Date(e.dataSaida.getTime() + cfg.diasAposSaida * DIA) : null,
          };
        }),
    };
  }

  // ------------------------------------------------------------------- envio

  /** Nome da empresa (filial emissora do pedido) que assina o convite. */
  private async empresaDoPedido(empresaId: number, pedidoId: number | null): Promise<string> {
    const ped = pedidoId ? await this.prisma.pedido.findUnique({ where: { id: pedidoId }, select: { filialId: true } }) : null;
    const filial = ped?.filialId
      ? await this.prisma.filial.findUnique({ where: { id: ped.filialId }, select: { nome: true, nomeFantasia: true } })
      : await this.prisma.filial.findFirst({ where: { empresaId, matriz: true }, select: { nome: true, nomeFantasia: true }, orderBy: { id: 'asc' } });
    return (filial?.nomeFantasia || filial?.nome || 'HC Quality').trim();
  }

  /**
   * Prévia do convite de uma pesquisa (o texto exato que o cliente recebe).
   * O HTML da prévia vai SEM a imagem de rastreio — abrir a prévia no ERP não
   * pode contar como "cliente abriu o e-mail". O envio monta com a imagem.
   */
  async previa(empresaId: number, id: number, comPixel = false) {
    const p = await this.prisma.pesquisaSatisfacao.findUnique({ where: { id } });
    if (!p || p.empresaId !== empresaId) throw new NotFoundException('Pesquisa não encontrada.');
    const [cli, ped, empresa] = await Promise.all([
      this.prisma.cliente.findUnique({ where: { id: p.clienteId }, select: { contato: true } }),
      p.pedidoId ? this.prisma.pedido.findUnique({ where: { id: p.pedidoId }, select: { numero: true } }) : null,
      this.empresaDoPedido(empresaId, p.pedidoId),
    ]);
    const base = { contato: cli?.contato, empresa, pedido: ped?.numero, link: this.linkDaPesquisa(p.token) };
    const t = textoDoConvite(base);
    const html = htmlDoConvite({ ...base, pixel: comPixel ? this.pixelDaPesquisa(p.token) : null });
    return { para: p.emailDestino, ...t, html, remetente: empresa };
  }

  /**
   * Envia o convite. Sem `ids` = todas as PENDENTES (uso do automático), respeitando
   * o intervalo por cliente: quem já recebeu um convite há menos de N dias não
   * recebe outro — a entrega fica como "agrupada". Com `ids` (clique de alguém na
   * tela) o intervalo não se aplica: quem pediu sabe o que está fazendo.
   */
  async enviar(empresaId: number, ids: number[] | undefined) {
    const cfg = await this.getConfig(empresaId);
    const manual = !!ids;
    const alvo = await this.prisma.pesquisaSatisfacao.findMany({
      where: manual ? { empresaId, id: { in: ids }, status: { not: 'respondida' } } : { empresaId, status: 'pendente' },
      orderBy: { entregueEm: 'asc' },
      take: 200,
    });
    const r = { enviadas: 0, agrupadas: 0, falhas: 0, semEmail: 0, simulado: !this.email.configurado, detalhes: [] as string[] };
    if (!alvo.length) return r;

    const corte = new Date(Date.now() - cfg.intervaloDias * DIA);
    const recentes = manual ? [] : await this.prisma.pesquisaSatisfacao.findMany({
      where: { empresaId, clienteId: { in: [...new Set(alvo.map((p) => p.clienteId))] }, enviadaEm: { gte: corte } },
      select: { clienteId: true },
    });
    const jaContatado = new Set(recentes.map((x) => x.clienteId));
    const agrupar: number[] = [];

    for (const p of alvo) {
      if (!emailValido(p.emailDestino)) { r.semEmail++; continue; }
      if (!manual && jaContatado.has(p.clienteId)) { agrupar.push(p.id); continue; }
      const pv = await this.previa(empresaId, p.id, true);
      const envio = await this.email.enviar({ para: p.emailDestino as string, assunto: pv.assunto, texto: pv.texto, html: pv.html, remetenteNome: pv.remetente });
      if (!envio.enviado && !envio.simulado) { r.falhas++; r.detalhes.push(`#${p.id}: ${envio.detalhe}`); continue; }
      await this.prisma.pesquisaSatisfacao.update({ where: { id: p.id }, data: { status: 'enviada', enviadaEm: new Date(), envios: { increment: 1 } } });
      jaContatado.add(p.clienteId);
      r.enviadas++;
    }
    if (agrupar.length) {
      await this.prisma.pesquisaSatisfacao.updateMany({ where: { id: { in: agrupar }, status: 'pendente' }, data: { status: 'agrupada' } });
      r.agrupadas = agrupar.length;
    }
    return r;
  }

  /** Registra o retorno dado ao cliente depois de uma avaliação. */
  async tratar(empresaId: number, id: number, tratativa: string, usuario: string) {
    const p = await this.prisma.pesquisaSatisfacao.findUnique({ where: { id } });
    if (!p || p.empresaId !== empresaId) throw new NotFoundException('Pesquisa não encontrada.');
    if (p.status !== 'respondida') throw new ConflictException('Só dá para registrar retorno de uma pesquisa já respondida.');
    const texto = (tratativa || '').trim();
    if (texto.length < 5) throw new BadRequestException('Descreva o retorno dado ao cliente.');
    return this.prisma.pesquisaSatisfacao.update({ where: { id }, data: { tratadaEm: new Date(), tratadaPor: usuario, tratativa: texto.slice(0, 2000) } });
  }

  // ----------------------------------------------------------------- público

  /**
   * O leitor de e-mail baixou a imagem do convite = e-mail aberto. Guarda a 1ª
   * abertura e soma as seguintes. Nunca falha para quem chama (é uma imagem).
   */
  async registrarAbertura(token: string): Promise<void> {
    if (!tokenValido(token)) return;
    try {
      const r = await this.prisma.pesquisaSatisfacao.updateMany({ where: { token }, data: { aberturas: { increment: 1 } } });
      if (r.count) await this.prisma.pesquisaSatisfacao.updateMany({ where: { token, abertoEm: null }, data: { abertoEm: new Date() } });
    } catch (e) {
      this.logger.warn(`Abertura do convite não registrada: ${String(e)}`);
    }
  }

  /** A página da pesquisa foi aberta pelo link (sinal firme de que o cliente viu o convite). */
  private async registrarVisita(id: number): Promise<void> {
    try {
      await this.prisma.pesquisaSatisfacao.update({ where: { id }, data: { visitas: { increment: 1 } } });
      await this.prisma.pesquisaSatisfacao.updateMany({ where: { id, visitadaEm: null }, data: { visitadaEm: new Date() } });
    } catch (e) {
      this.logger.warn(`Visita à pesquisa não registrada: ${String(e)}`);
    }
  }

  /** Dados que a página pública mostra — só o necessário para o cliente reconhecer a entrega. */
  async publico(token: string) {
    const p = token ? await this.prisma.pesquisaSatisfacao.findUnique({ where: { token } }) : null;
    if (!p) throw new NotFoundException('Pesquisa não encontrada. Confira o link recebido.');
    if (p.status !== 'respondida') await this.registrarVisita(p.id);
    const [ped, exp, empresa] = await Promise.all([
      p.pedidoId ? this.prisma.pedido.findUnique({ where: { id: p.pedidoId }, select: { numero: true, itens: { select: { descricao: true, quantidade: true } } } }) : null,
      this.prisma.expedicao.findUnique({ where: { id: p.expedicaoId }, select: { itens: true, pecas: true, nf: true } }),
      this.empresaDoPedido(p.empresaId, p.pedidoId),
    ]);
    const snap = Array.isArray(exp?.itens) ? (exp?.itens as Array<{ descricao?: string; quantidade?: number }>) : null;
    const itens = (snap && snap.length ? snap : ped?.itens ?? [])
      .filter((i) => Number(i.quantidade) > 0)
      .slice(0, 12)
      .map((i) => ({ descricao: String(i.descricao ?? '').slice(0, 80), quantidade: Number(i.quantidade) }));
    return {
      empresa,
      pedido: ped?.numero ?? null,
      nf: exp?.nf ?? null,
      pecas: exp?.pecas ?? null,
      entregueEm: p.entregueEm,
      itens,
      respondida: p.status === 'respondida',
    };
  }

  async responder(token: string, body: unknown, ip: string | null) {
    const p = token ? await this.prisma.pesquisaSatisfacao.findUnique({ where: { token } }) : null;
    if (!p) throw new NotFoundException('Pesquisa não encontrada. Confira o link recebido.');
    if (p.status === 'respondida') throw new ConflictException('Esta pesquisa já foi respondida. Obrigado!');
    const v = validarResposta(body);
    if (!v.ok) throw new BadRequestException(v.erro);
    // updateMany com o status na condição: dois envios simultâneos não gravam duas vezes.
    const g = await this.prisma.pesquisaSatisfacao.updateMany({
      where: { id: p.id, status: { not: 'respondida' } },
      data: { ...v.dados, status: 'respondida', respondidaEm: new Date(), respondeuIp: ip ? ip.slice(0, 60) : null },
    });
    if (!g.count) throw new ConflictException('Esta pesquisa já foi respondida. Obrigado!');

    // Avaliação baixa: avisa a casa na hora (se houver e-mail de aviso configurado).
    const ruins = criteriosCriticos(v.dados);
    if (ruins.length) {
      const cfg = await this.prisma.posVendaConfig.findUnique({ where: { empresaId: p.empresaId } });
      if (cfg?.copiaPara) {
        const [cli, ped] = await Promise.all([
          this.prisma.cliente.findUnique({ where: { id: p.clienteId }, select: { nome: true, fantasia: true, telefone: true } }),
          p.pedidoId ? this.prisma.pedido.findUnique({ where: { id: p.pedidoId }, select: { numero: true } }) : null,
        ]);
        await this.email.enviar({
          para: cfg.copiaPara,
          assunto: `Pós-venda: avaliação baixa — ${cli?.fantasia || cli?.nome || 'cliente'}${ped?.numero ? ' · ' + ped.numero : ''}`,
          texto: [
            `Cliente: ${cli?.fantasia || cli?.nome || '#' + p.clienteId}${cli?.telefone ? ' · ' + cli.telefone : ''}`,
            `Pedido: ${ped?.numero ?? '—'}`,
            `Pontos críticos: ${ruins.join(', ')}`,
            `Notas — atendimento ${v.dados.notaAtendimento}, qualidade ${v.dados.notaQualidade}, prazo ${v.dados.notaPrazo}, pedido conforme ${v.dados.notaPedido ?? '—'}, recomendaria ${v.dados.recomenda ?? '—'}`,
            v.dados.comentario ? `Comentário: ${v.dados.comentario}` : 'Sem comentário.',
            v.dados.respondeuNome ? `Respondido por: ${v.dados.respondeuNome}` : '',
            '',
            'Registre o retorno dado ao cliente na tela Pós-venda do ERP.',
          ].filter((l) => l !== '').join('\n'),
        }).catch((e) => this.logger.error(`Aviso de avaliação baixa não enviado: ${String(e)}`));
      }
    }
    return { ok: true };
  }
}
