import { randomInt } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../auth/auth.types';
import { NfeService } from '../nfe/nfe.service';
import { EmbalagensService } from '../embalagens/embalagens.service';
import { perfilPodeAcessar } from '../common/rbac/acesso.config';

/** Transporte que vai na NF — o mesmo que a tela de emissão preenche sozinha. */
interface Transporte { volumes?: number; especie?: string; pesoLiquido?: number; pesoBruto?: number; dimensoes?: string; valorFrete?: number }

interface Preparo {
  codigo: string;
  expedicaoId: number;
  expedicao: string;
  pedido: string;
  chatId: string;
  transporte: Transporte;
  resumo: string;
  expira: number;
}

const dinheiro = (v: number) => 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Mostra CNPJ inteiro; CPF (pessoa física) sai mascarado. */
function documento(d?: string | null): string {
  const n = String(d ?? '').replace(/\D/g, '');
  if (n.length === 14) return n.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  if (n.length === 11) return 'CPF ***.' + n.slice(3, 6) + '.***-**';
  return n || 'sem documento';
}

/**
 * ROBÔ FISCAL (Bia) — emite a NF-e de venda de uma expedição, pelo mesmo caminho
 * da tela (NfeService.emitir), em DOIS passos:
 *
 *  1. preparar: confere o que vai na nota (itens, valor, emitente, destinatário,
 *     volumes, peso, frete) e BLOQUEIA o que não bate — conferência pela metade,
 *     volumes montados com menos peças do que a nota levaria, nota já emitida.
 *     Devolve um código de 4 dígitos.
 *  2. confirmar: uma PESSOA com permissão de emitir NF no ERP escreve
 *     "EMITIR NF 1234" no chat. Só aí a nota vai para a SEFAZ.
 *
 * A confirmação é lida da mensagem da pessoa (equipe.service), nunca de uma
 * ferramenta da IA: o robô não consegue se autoconfirmar.
 */
@Injectable()
export class FiscalEquipeService {
  private readonly logger = new Logger('Fiscal');
  private readonly preparos = new Map<string, Preparo>();
  static VALIDADE_MS = 2 * 60 * 60 * 1000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly nfe: NfeService,
    private readonly embalagens: EmbalagensService,
  ) {}

  /** Quem pode confirmar: o mesmo perfil que emite NF na tela (controller da NF-e). */
  static podeEmitir(user: AuthUser): boolean {
    try { return perfilPodeAcessar(user.acesso, 'expedicao') || perfilPodeAcessar(user.acesso, 'receber'); } catch { return false; }
  }

  /** Expedições sem NF válida, das mais novas para as mais antigas. */
  private async clientesDa(empresaId: number) {
    return (await this.prisma.cliente.findMany({ where: { empresaId }, select: { id: true } })).map((c) => c.id);
  }

  async pendentes(empresaId: number) {
    const exps = await this.prisma.expedicao.findMany({
      where: { nf: null, clienteId: { in: await this.clientesDa(empresaId) }, data: { gte: new Date(Date.now() - 90 * 864e5) } },
      orderBy: { id: 'desc' }, take: 30,
      select: { id: true, numero: true, pecas: true, pecasConferidas: true, conferenciaStatus: true, pedidoId: true, clienteId: true, data: true },
    });
    const pedidos = await this.prisma.pedido.findMany({ where: { id: { in: exps.map((e) => e.pedidoId).filter((x): x is number => x != null) } }, select: { id: true, numero: true } });
    const clientes = await this.prisma.cliente.findMany({ where: { id: { in: exps.map((e) => e.clienteId) } }, select: { id: true, nome: true } });
    const pn = new Map(pedidos.map((p) => [p.id, p.numero]));
    const cn = new Map(clientes.map((c) => [c.id, c.nome]));
    return exps.map((e) => ({
      expedicao: e.numero, pedido: e.pedidoId ? pn.get(e.pedidoId) ?? null : null, cliente: cn.get(e.clienteId) ?? null,
      pecas: e.pecas, conferidas: e.pecasConferidas, conferencia: e.conferenciaStatus, data: e.data.toISOString().slice(0, 10),
    }));
  }

  /** "EXP-0217", "0217", "PV116" → a expedição. */
  private async resolver(empresaId: number, ref: string) {
    const r = String(ref ?? '').trim().toUpperCase().replace(/\s+/g, '');
    const pv = /^PV-?(\d+)$/.exec(r);
    if (pv) {
      const ped = await this.prisma.pedido.findFirst({ where: { empresaId, numero: { in: [`PV${pv[1]}`, `PV-${pv[1]}`, `PV${pv[1].padStart(3, '0')}`] } }, select: { id: true, numero: true } });
      if (!ped) throw new Error(`Não achei o pedido ${r}.`);
      const exps = await this.prisma.expedicao.findMany({ where: { pedidoId: ped.id }, orderBy: { id: 'desc' }, select: { id: true, numero: true, nf: true } });
      const sem = exps.filter((e) => !e.nf);
      if (!exps.length) throw new Error(`${ped.numero} ainda não tem expedição. A NF sai de uma expedição.`);
      if (!sem.length) throw new Error(`${ped.numero} já tem NF em todas as expedições: ${exps.map((e) => `${e.numero} → NF ${e.nf}`).join('; ')}.`);
      if (sem.length > 1) throw new Error(`${ped.numero} tem ${sem.length} expedições sem NF (${sem.map((e) => e.numero).join(', ')}). Diga qual.`);
      return sem[0].id;
    }
    const num = /^(?:EXP-?)?(\d{1,5})$/.exec(r);
    if (!num) throw new Error(`Não entendi "${ref}". Use o número da expedição (EXP-0217) ou do pedido (PV116).`);
    const exp = await this.prisma.expedicao.findFirst({ where: { numero: `EXP-${num[1].padStart(4, '0')}`, clienteId: { in: await this.clientesDa(empresaId) } }, select: { id: true } });
    if (!exp) throw new Error(`Não achei a expedição EXP-${num[1].padStart(4, '0')}.`);
    return exp.id;
  }

  /** Passo 1: confere tudo e devolve o código de confirmação (ou o motivo de não dar). */
  async preparar(empresaId: number, ref: string, chatId: string, extra?: { volumes?: number; especie?: string }) {
    let expId: number;
    try { expId = await this.resolver(empresaId, ref); } catch (e) { return { ok: false, erro: (e as Error).message }; }
    const exp = await this.prisma.expedicao.findUnique({ where: { id: expId }, omit: { canhotoImg: true, conferidos: true } });
    if (!exp) return { ok: false, erro: 'Expedição não encontrada.' };
    const ja = await this.prisma.notaFiscal.findFirst({ where: { expedicaoId: exp.id, status: { in: ['pendente', 'autorizada', 'simulada'] } }, select: { numero: true, status: true } });
    if (ja || exp.nf) return { ok: false, erro: `${exp.numero} já tem a NF ${ja?.numero ?? exp.nf} (${ja?.status ?? 'emitida'}). Não emito outra.` };

    const peso = await this.embalagens.pesoDaExpedicao(empresaId, exp.id) as {
      itens?: Array<{ descricao: string; cor?: string | null; quantidade: number; valorUnit?: number; grade?: Record<string, number> | null }>;
      valor?: number; volumes?: number; pesoLiquido?: number; pesoBruto?: number; dimensoes?: string; pendencias?: string[];
      bonificacao?: boolean; semPeso?: number; totalPedido?: number;
    };
    if (peso.pendencias?.length) return { ok: false, erro: `Ainda não dá para emitir ${exp.numero}: o sistema não sabe o que ela leva.\n${peso.pendencias.join('\n')}\nO administrador define em Expedição › Emitir NF › "Definir o que vai na nota".` };
    const itens = peso.itens ?? [];
    const pecasNota = itens.reduce((a, i) => a + (Number(i.quantidade) || 0), 0);
    if (!pecasNota) return { ok: false, erro: `${exp.numero} está sem itens para a nota.` };

    // O que saiu de verdade tem que bater com o que a nota leva.
    const caixas = (exp.caixas as Array<{ pecas?: number }> | null) ?? [];
    const nasCaixas = caixas.reduce((a, c) => a + (Number(c.pecas) || 0), 0);
    const bloqueios: string[] = [];
    if (exp.conferenciaStatus !== 'despachado' && exp.pecasConferidas > 0 && exp.pecasConferidas < pecasNota) {
      bloqueios.push(`a conferência está em ${exp.pecasConferidas} de ${pecasNota} peças — a nota sairia com ${pecasNota}`);
    }
    if (nasCaixas > 0 && nasCaixas < pecasNota) bloqueios.push(`os volumes montados levam ${nasCaixas} peças e a nota levaria ${pecasNota}`);
    if (bloqueios.length) {
      return { ok: false, erro: `Não emito ${exp.numero} assim: ${bloqueios.join('; ')}. Se só parte vai sair agora, termine a conferência do que vai e separe o resto em outra expedição; se vai tudo, termine de bipar.` };
    }

    const pedido = exp.pedidoId ? await this.prisma.pedido.findUnique({ where: { id: exp.pedidoId }, select: { numero: true, filialId: true, valorFrete: true, clienteUnidadeId: true } }) : null;
    const filial = pedido?.filialId
      ? await this.prisma.filial.findUnique({ where: { id: pedido.filialId }, select: { nome: true, nfeAmbiente: true } })
      : await this.prisma.filial.findFirst({ where: { empresaId, matriz: true }, select: { nome: true, nfeAmbiente: true } });
    const cliente = await this.prisma.cliente.findUnique({ where: { id: exp.clienteId }, select: { nome: true, cnpjCpf: true, municipio: true, uf: true } });
    const uni = pedido?.clienteUnidadeId ? await this.prisma.clienteUnidade.findUnique({ where: { id: pedido.clienteUnidadeId }, select: { nome: true, cnpjCpf: true, municipio: true, uf: true } }) : null;
    const dest = uni?.cnpjCpf ? uni : cliente;

    const transporte: Transporte = {
      volumes: extra?.volumes && extra.volumes > 0 ? Math.round(extra.volumes) : (peso.volumes || caixas.length || 1),
      especie: extra?.especie || (caixas.length && (caixas as Array<{ tipo?: string }>).every((c) => c.tipo === 'fardo') ? 'Fardo' : 'Caixa'),
      ...(peso.pesoLiquido ? { pesoLiquido: peso.pesoLiquido } : {}),
      ...(peso.pesoBruto ? { pesoBruto: peso.pesoBruto } : {}),
      ...(peso.dimensoes ? { dimensoes: peso.dimensoes } : {}),
      ...(Number(pedido?.valorFrete) > 0 ? { valorFrete: Number(pedido!.valorFrete) } : {}),
    };
    const valor = Number(peso.valor ?? itens.reduce((a, i) => a + i.quantidade * (Number(i.valorUnit) || 0), 0));
    const producao = String(filial?.nfeAmbiente ?? '').toLowerCase().startsWith('prod');
    const linhas = itens.map((i) => {
      const g = i.grade ? Object.entries(i.grade).filter(([, q]) => Number(q) > 0).map(([t, q]) => `${t} ${q}`).join(' · ') : '';
      return `• ${i.quantidade}× ${i.descricao}${i.cor ? ' · ' + i.cor : ''}${g ? ' (' + g + ')' : ''} = ${dinheiro(i.quantidade * (Number(i.valorUnit) || 0))}`;
    });
    const avisos = [
      exp.pecasConferidas === 0 && exp.conferenciaStatus !== 'despachado' ? '⚠ a expedição ainda não foi conferida (bipada)' : '',
      peso.semPeso ? `⚠ ${peso.semPeso} peça(s) sem peso no cadastro — o peso é estimado` : '',
      !producao ? '⚠ emitente em HOMOLOGAÇÃO: a nota sai SEM valor fiscal' : '',
    ].filter(Boolean);

    const codigo = String(randomInt(1000, 10000));
    const resumo = [
      `🧾 NF-e de venda · ${exp.numero}${pedido ? ' · ' + pedido.numero : ''}`,
      `Emitente: ${filial?.nome ?? 'matriz'}`,
      `Destinatário: ${dest?.nome ?? '—'} · ${documento(dest?.cnpjCpf)}${dest?.municipio ? ' · ' + dest.municipio + '/' + (dest.uf ?? '') : ''}`,
      ...linhas,
      `Total: ${pecasNota} peças · ${peso.bonificacao ? 'bonificação (sem cobrança)' : dinheiro(valor)}${transporte.valorFrete ? ' + frete ' + dinheiro(transporte.valorFrete) : ''}`,
      `Volumes: ${transporte.volumes} ${transporte.especie}${transporte.pesoBruto ? ' · ' + transporte.pesoBruto + ' kg bruto' : ''}`,
      ...avisos,
    ].join('\n');
    // Um preparo por expedição: preparar de novo invalida o código anterior.
    for (const [k, p] of this.preparos) if (p.expedicaoId === exp.id || p.expira < Date.now()) this.preparos.delete(k);
    this.preparos.set(codigo, { codigo, expedicaoId: exp.id, expedicao: exp.numero, pedido: pedido?.numero ?? '—', chatId, transporte, resumo, expira: Date.now() + FiscalEquipeService.VALIDADE_MS });
    return { ok: true, codigo, resumo, comoConfirmar: `Quem pode emitir NF no ERP confirma escrevendo: EMITIR NF ${codigo} (vale 2 horas).` };
  }

  /** Passo 2: a pessoa confirmou com o código. Emite pela SEFAZ e devolve o texto para o chat. */
  async confirmar(codigo: string, user: AuthUser, chatId: string): Promise<{ texto: string; notaId?: number; pendente?: boolean }> {
    const p = this.preparos.get(codigo);
    if (!p || p.expira < Date.now()) return { texto: `Não tenho NF preparada com o código ${codigo} (ou passou de 2 horas). Peça para a Bia preparar de novo.` };
    if (p.chatId !== chatId) return { texto: `O código ${codigo} foi gerado em outra conversa. Confirme lá.` };
    if (!FiscalEquipeService.podeEmitir(user)) return { texto: `${user.nome ?? user.usuario}, o seu acesso no ERP não emite NF. Quem tem acesso à Expedição ou ao Financeiro precisa confirmar.` };
    this.preparos.delete(codigo); // vale uma vez só
    try {
      const n = await this.nfe.emitir(p.expedicaoId, user.empresaId, user.usuario, p.transporte) as { id?: number; numero?: string; status?: string; motivo?: string };
      if (n.status === 'autorizada') return { notaId: n.id, texto: `✅ NF ${n.numero} AUTORIZADA · ${p.expedicao} (${p.pedido}). O DANFE e o XML estão no ERP › Notas fiscais; a conta a receber já foi lançada. Emitida a pedido de ${user.nome ?? user.usuario}.` };
      if (n.status === 'simulada') return { notaId: n.id, texto: `NF ${n.numero} gerada em MODO SIMULADO (sem valor fiscal) · ${p.expedicao}.` };
      if (n.status === 'rejeitada') return { texto: `❌ A SEFAZ rejeitou a nota de ${p.expedicao}: ${n.motivo ?? 'sem motivo informado'}. Nada foi cobrado. Corrija o que ela apontou e me peça para preparar de novo.` };
      return { notaId: n.id, pendente: true, texto: `NF ${n.numero ?? ''} enviada à SEFAZ (${p.expedicao}); está processando. Aviso aqui quando autorizar.` };
    } catch (e) {
      this.logger.warn(`emitir ${p.expedicao}: ${(e as Error).message}`);
      return { texto: `Não emiti a nota de ${p.expedicao}: ${(e as Error).message}` };
    }
  }

  /** Nota que ficou processando: consulta a SEFAZ até sair o resultado. */
  async acompanhar(notaId: number, empresaId: number, avisar: (texto: string) => Promise<void>, esperas = [20_000, 60_000, 180_000]) {
    for (const ms of esperas) {
      await new Promise((r) => setTimeout(r, ms));
      try {
        const n = await this.nfe.consultar(notaId, empresaId) as { numero?: string; status?: string; motivo?: string };
        if (n.status === 'autorizada') return avisar(`✅ NF ${n.numero} AUTORIZADA pela SEFAZ. DANFE e XML no ERP › Notas fiscais.`);
        if (n.status === 'rejeitada') return avisar(`❌ A SEFAZ rejeitou a NF ${n.numero}: ${n.motivo ?? 'sem motivo informado'}.`);
      } catch (e) {
        this.logger.warn(`consultar NF ${notaId}: ${(e as Error).message}`);
      }
    }
    return avisar('A SEFAZ ainda não respondeu sobre a nota. Consulte no ERP › Notas fiscais em alguns minutos.');
  }
}
