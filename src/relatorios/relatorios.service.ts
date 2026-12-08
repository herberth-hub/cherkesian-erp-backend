import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../auth/auth.types';
import { Area, perfilPodeAcessar } from '../common/rbac/acesso.config';
import { novoDocumento, tabela, totalDestaque, money, dataBR, Pdf } from '../documentos/pdf.renderer';
import { Workbook } from 'exceljs';
import JSZip from 'jszip';
import { NfeService } from '../nfe/nfe.service';
import { calcularStatusTitulo } from '../financeiro/titulo-status.util';
import { clientesDaCarteira, ehVendedor } from '../common/rbac/carteira';

type Coluna = { titulo: string; largura: number; alinhamento?: 'left' | 'right' };
export interface Filtros {
  de?: string;
  ate?: string;
  status?: string;
  /** CNPJ emissor. Sem ele o relatório sai com TODAS as empresas juntas. */
  filialId?: number;
  /** Um cliente só (contas a receber): o extrato de quanto ele deve. */
  clienteId?: number;
  /** Competência "AAAA-MM": preenche o período com o mês inteiro. */
  comp?: string;
  /**
   * O QUE SAI no relatório: colunas escolhidas, por índice ("0,1,4") ou pelo
   * título ("Número,Cliente,Valor"). Em branco, saem todas. Existe porque um
   * relatório com dezesseis colunas não cabe no papel nem na cabeça de quem
   * lê — quem pede escolhe o recorte.
   */
  colunas?: string;
  /**
   * CARTEIRA do vendedor — preenchido só pelo serviço (`dados`), nunca pela URL:
   * o controller monta os filtros campo a campo e este não está entre eles.
   * Presente => os relatórios de pedidos, bonificações, clientes e comissões
   * saem só com o que é dele. Sem isto o vendedor exportava a empresa inteira
   * em PDF/Excel, inclusive a comissão dos colegas, pelo botão da própria tela.
   */
  carteira?: { clienteIds: number[]; vendedorId: number; usuario: string; nome: string };
}

/** Recorte de PEDIDOS pela carteira (mesmo critério da lista de pedidos). */
function pedidosDaCarteira(f: Filtros) {
  if (!f.carteira) return {};
  const c = f.carteira;
  return { OR: [{ clienteId: { in: c.clienteIds } }, { vendedorId: c.vendedorId }, { criadoPor: c.usuario }] };
}

/** Texto comparável: sem acento, sem caixa, sem espaço sobrando. */
function chave(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
}

/**
 * Aplica a escolha de colunas sobre o resultado do relatório. Mantém a ORDEM
 * definida pelo relatório (não a ordem em que a pessoa marcou), porque é a ordem
 * que faz sentido de ler. Seleção vazia ou que não casa com nada = tudo.
 */
export function recortarColunas(
  colunas: Coluna[],
  linhas: string[][],
  escolha?: string,
): { colunas: Coluna[]; linhas: string[][] } {
  const pedidos = String(escolha ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!pedidos.length) return { colunas, linhas };
  const querIndice = new Set<number>();
  for (const p of pedidos) {
    const n = Number(p);
    if (Number.isInteger(n) && n >= 0 && n < colunas.length) { querIndice.add(n); continue; }
    const i = colunas.findIndex((c) => chave(c.titulo) === chave(p));
    if (i >= 0) querIndice.add(i);
  }
  if (!querIndice.size) return { colunas, linhas };
  const indices = [...querIndice].sort((a, b) => a - b);
  return {
    colunas: indices.map((i) => colunas[i]),
    linhas: linhas.map((l) => indices.map((i) => l[i] ?? '')),
  };
}

/**
 * Encaixa as colunas na largura do papel, mantendo a proporção entre elas.
 * Sem isso, um relatório largo (ou um recorte estreito) sai transbordando a
 * margem ou espremido num canto da folha.
 */
export function ajustarLarguras(colunas: Coluna[], larguraUtil: number): Coluna[] {
  const soma = colunas.reduce((s, c) => s + c.largura, 0);
  if (!soma) return colunas;
  const fator = larguraUtil / soma;
  return colunas.map((c) => ({ ...c, largura: Math.floor(c.largura * fator) }));
}
interface Relatorio {
  area: Area;
  titulo: string;
  build: (empresaId: number, f: Filtros) => Promise<{ colunas: Coluna[]; linhas: string[][]; total?: { rotulo: string; valor: string } }>;
}

const n = (v: unknown) => Number(v ?? 0);

/** Fragmento de período (gte/lte) para o campo de data do tipo, se informado. */
function periodo(campo: string, f: Filtros): Record<string, unknown> {
  const w: Record<string, Date> = {};
  if (f.de) w.gte = new Date(f.de + 'T00:00:00');
  if (f.ate) w.lte = new Date(f.ate + 'T23:59:59');
  return Object.keys(w).length ? { [campo]: w } : {};
}
/** Igualdade de status no campo indicado, se informado. */
function statusEq(campo: string, f: Filtros): Record<string, unknown> {
  if (!f.status) return {};
  // "aberto" não é um status gravado: é tudo que ainda não foi pago
  // (a vencer, vencendo e vencida). É o que se pede para cobrar um cliente.
  if (f.status === 'aberto') return { [campo]: { not: 'pago' } };
  return { [campo]: f.status };
}
/** Recorte por CNPJ emissor — é o que separa as empresas no relatório. */
function filialEq(f: Filtros): Record<string, unknown> {
  return f.filialId ? { filialId: f.filialId } : {};
}
/**
 * "AAAA-MM" -> primeiro e último dia do mês. A contabilidade trabalha por
 * COMPETÊNCIA, não por intervalo solto de datas; escolher o mês evita o erro
 * clássico de pegar 30 ou 31 dias errados na virada.
 */
export function periodoDaCompetencia(comp?: string): { de?: string; ate?: string } {
  const m = /^(\d{4})-(\d{1,2})$/.exec((comp || '').trim());
  if (!m) return {};
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  if (!(mes >= 1 && mes <= 12)) return {};
  const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const mm = String(mes).padStart(2, '0');
  return { de: `${ano}-${mm}-01`, ate: `${ano}-${mm}-${String(ultimo).padStart(2, '0')}` };
}

/**
 * Relatórios em PDF (papel timbrado) por área. Um botão "Relatório" em cada tela
 * baixa a listagem completa. RBAC é validado POR TIPO (mesmo mapa de áreas).
 */
@Injectable()
export class RelatoriosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly nfe: NfeService,
  ) {}

  /** Cabeçalho de cada relatório, descoberto uma vez (é fixo no código). */
  private readonly cacheColunas = new Map<string, string[]>();

  /** CNPJs emissores da empresa — a contabilidade escolhe um para separar o relatório. */
  async empresas(empresaId: number) {
    return this.prisma.filial.findMany({
      where: { empresaId },
      select: { id: true, nome: true, cnpj: true, matriz: true },
      orderBy: [{ matriz: 'desc' }, { nome: 'asc' }],
    });
  }

  /**
   * ZIP com os XMLs das NF-e do período/empresa. Cada XML vem da Focus (é o
   * documento oficial, não o payload que enviamos). Notas simuladas e as que ainda
   * não têm XML ficam de fora e saem listadas num `_notas-sem-xml.txt` dentro do
   * pacote — a contadora precisa saber o que NÃO veio, não só o que veio.
   */
  async xmlZip(user: AuthUser, filtros: Filtros): Promise<{ buffer: Buffer; nome: string; total: number }> {
    if (!perfilPodeAcessar(user.acesso, 'expedicao') && !perfilPodeAcessar(user.acesso, 'receber')) {
      throw new ForbiddenException('Seu perfil não pode baixar os XMLs fiscais.');
    }
    const f = await this.normalizar(filtros, user.empresaId);
    const notas = await this.prisma.notaFiscal.findMany({
      where: {
        empresaId: user.empresaId,
        ...filialEq(f),
        ...periodo('emitidaEm', f),
        // Cancelada entra: a contabilidade precisa dela para justificar o número.
        status: { in: ['autorizada', 'cancelada'] },
        provedor: 'focusnfe',
      },
      select: { id: true, numero: true, status: true, emitidaEm: true },
      orderBy: { emitidaEm: 'asc' },
      take: 1000,
    });
    if (!notas.length) throw new NotFoundException('Nenhuma NF-e autorizada nesse período/empresa.');

    const zip = new JSZip();
    const falhas: string[] = [];
    let ok = 0;
    for (const n of notas) {
      try {
        const arq = await this.nfe.baixarArquivo(n.id, user.empresaId, 'xml');
        zip.file(`${n.status === 'cancelada' ? 'canceladas/' : ''}${arq.filename}`, arq.content);
        ok++;
      } catch (e) {
        falhas.push(`${n.numero} (${n.status}) — ${(e as Error).message}`);
      }
    }
    if (falhas.length) {
      zip.file('_notas-sem-xml.txt', `Estas notas do período não tiveram o XML baixado:\n\n${falhas.join('\n')}\n`);
    }
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    return { buffer, nome: `xml-nfe${f.sufixo ? '-' + f.sufixo : ''}`, total: ok };
  }

  /** Dados estruturados do relatório (reaproveitados por PDF e Excel). */
  private async dados(tipo: string, user: AuthUser, filtros: Filtros) {
    const rel = this.relatorios()[tipo];
    if (!rel) throw new NotFoundException('Relatório desconhecido.');
    if (!perfilPodeAcessar(user.acesso, rel.area)) {
      throw new ForbiddenException('Seu perfil não pode gerar este relatório.');
    }
    const f = await this.normalizar(filtros, user.empresaId);
    if (ehVendedor(user)) {
      f.carteira = { clienteIds: await clientesDaCarteira(this.prisma, user), vendedorId: user.sub, usuario: user.usuario, nome: user.nome };
    }
    const bruto = await rel.build(user.empresaId, f);
    const total = bruto.total;
    const { colunas, linhas } = recortarColunas(bruto.colunas, bruto.linhas, f.colunas);
    const descFiltro = [
      f.clienteNome ? `Cliente: ${f.clienteNome}` : '',
      f.empresaNome ? `Empresa: ${f.empresaNome}` : 'Empresa: TODAS',
      f.comp ? `Competência: ${f.comp}` : (f.de || f.ate ? `Período: ${f.de ? dataBR(f.de) : '…'} a ${f.ate ? dataBR(f.ate) : '…'}` : ''),
      f.status ? `Status: ${f.status === 'aberto' ? 'em aberto (não pagos)' : f.status}` : '',
      // Quem lê precisa saber que está vendo um RECORTE, não o relatório inteiro.
      colunas.length < bruto.colunas.length ? `Colunas: ${colunas.map((c) => c.titulo).join(', ')}` : '',
    ].filter(Boolean).join('   ·   ');
    return { titulo: rel.titulo, colunas, linhas, total, descFiltro, sufixo: f.sufixo };
  }

  /**
   * Colunas disponíveis do relatório — é o que a tela mostra para a pessoa
   * marcar o que deve sair. Passa pelo MESMO RBAC da geração: quem não pode
   * emitir o relatório também não descobre por aqui o que ele tem dentro.
   */
  async colunas(tipo: string, user: AuthUser): Promise<{ titulo: string; colunas: string[] }> {
    const rel = this.relatorios()[tipo];
    if (!rel) throw new NotFoundException('Relatório desconhecido.');
    if (!perfilPodeAcessar(user.acesso, rel.area)) {
      throw new ForbiddenException('Seu perfil não pode gerar este relatório.');
    }
    const emCache = this.cacheColunas.get(tipo);
    if (emCache) return { titulo: rel.titulo, colunas: emCache };
    // Monta com filtro vazio só para conhecer o cabeçalho (as linhas são
    // descartadas). O cabeçalho é fixo no código, então basta descobrir uma vez.
    const { colunas } = await rel.build(user.empresaId, {});
    const titulos = colunas.map((c) => c.titulo);
    this.cacheColunas.set(tipo, titulos);
    return { titulo: rel.titulo, colunas: titulos };
  }

  /** Aplica a competência sobre o período e resolve o nome da empresa escolhida. */
  private async normalizar(filtros: Filtros, empresaId: number): Promise<Filtros & { empresaNome?: string; clienteNome?: string; sufixo: string }> {
    const f: Filtros & { empresaNome?: string; clienteNome?: string; sufixo: string } = { ...filtros, sufixo: '' };
    if (f.clienteId) {
      const cli = await this.prisma.cliente.findFirst({ where: { id: Number(f.clienteId), empresaId }, select: { nome: true, cnpjCpf: true } });
      if (!cli) throw new NotFoundException('Cliente não encontrado.');
      f.clienteNome = cli.cnpjCpf ? `${cli.nome} (${cli.cnpjCpf})` : cli.nome;
    }
    if (f.comp) {
      const p = periodoDaCompetencia(f.comp);
      if (p.de) { f.de = p.de; f.ate = p.ate; } else delete f.comp;
    }
    if (f.filialId) {
      const fil = await this.prisma.filial.findFirst({ where: { id: Number(f.filialId), empresaId }, select: { nome: true } });
      if (!fil) throw new NotFoundException('Empresa (CNPJ emissor) não encontrada.');
      f.empresaNome = fil.nome;
    }
    // Nome do arquivo: a contadora baixa vários e precisa diferenciar sem abrir.
    const slug = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 28);
    f.sufixo = [f.clienteNome ? slug(f.clienteNome) : '', f.empresaNome ? slug(f.empresaNome) : '', f.comp || ''].filter(Boolean).join('-');
    return f;
  }

  async gerar(tipo: string, user: AuthUser, filtros: Filtros = {}): Promise<{ doc: Pdf; nome: string }> {
    const d = await this.dados(tipo, user, filtros);
    const doc = novoDocumento(d.titulo, `${d.linhas.length} registro(s)`);
    if (d.descFiltro) {
      doc.moveDown(0.3).fillColor('#807d72').font('Helvetica').fontSize(9).text('Filtros aplicados — ' + d.descFiltro);
      doc.moveDown(0.2).fillColor('#242a26');
    }
    if (d.linhas.length) {
      // As larguras são proporções, não medidas: encaixa o conjunto escolhido na
      // folha. Antes, o relatório de notas (16 colunas) transbordava a margem, e
      // um recorte de 3 colunas sobrava espaço vazio na direita.
      tabela(doc, ajustarLarguras(d.colunas, doc.page.width - 100), d.linhas);
      if (d.total) totalDestaque(doc, d.total.rotulo, d.total.valor);
    } else {
      doc.moveDown(1).fillColor('#807d72').font('Helvetica').fontSize(11).text('Nenhum registro para este relatório.');
    }
    return { doc, nome: `relatorio-${tipo}` };
  }

  /** Mesmo relatório em Excel (.xlsx), com os tons da marca no cabeçalho. */
  async xlsx(tipo: string, user: AuthUser, filtros: Filtros = {}): Promise<{ buffer: Buffer; nome: string }> {
    const d = await this.dados(tipo, user, filtros);
    const wb = new Workbook();
    wb.creator = 'Grupo Cherkesian · ERP';
    const ws = wb.addWorksheet('Relatório');
    const nCols = Math.max(1, d.colunas.length);

    ws.mergeCells(1, 1, 1, nCols);
    const tCell = ws.getCell(1, 1);
    tCell.value = d.titulo;
    tCell.font = { bold: true, size: 14, color: { argb: 'FF1E2C48' } };

    let headerRow = 3;
    if (d.descFiltro) {
      ws.mergeCells(2, 1, 2, nCols);
      const fCell = ws.getCell(2, 1);
      fCell.value = 'Filtros: ' + d.descFiltro;
      fCell.font = { size: 9, color: { argb: 'FF807D72' } };
      headerRow = 4;
    }

    const hr = ws.getRow(headerRow);
    d.colunas.forEach((c, i) => {
      const cell = hr.getCell(i + 1);
      cell.value = c.titulo;
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E2C48' } };
      cell.alignment = { horizontal: c.alinhamento === 'right' ? 'right' : 'left' };
    });
    hr.commit();

    d.linhas.forEach((l) => {
      const r = ws.addRow(l);
      d.colunas.forEach((c, i) => { if (c.alinhamento === 'right') r.getCell(i + 1).alignment = { horizontal: 'right' }; });
    });
    if (d.total) {
      const tr = ws.addRow([]);
      tr.getCell(1).value = d.total.rotulo;
      tr.getCell(Math.max(1, nCols)).value = d.total.valor;
      tr.font = { bold: true };
    }

    d.colunas.forEach((c, i) => {
      const maxLen = Math.max(c.titulo.length, ...d.linhas.map((l) => String(l[i] ?? '').length), 8);
      ws.getColumn(i + 1).width = Math.min(52, maxLen + 3);
    });

    const buf = await wb.xlsx.writeBuffer();
    return { buffer: Buffer.from(buf), nome: `relatorio-${tipo}` };
  }

  private relatorios(): Record<string, Relatorio> {
    return {
      pedidos: {
        area: 'vendas',
        titulo: 'Relatório de Pedidos',
        build: async (empresaId, f) => {
          const regs = await this.prisma.pedido.findMany({ where: { empresaId, ...pedidosDaCarteira(f), ...filialEq(f), ...periodo('data', f), ...statusEq('etapa', f) }, include: { cliente: { select: { nome: true } } }, orderBy: { id: 'desc' }, take: 500 });
          const total = regs.reduce((s, p) => s + n(p.valorTotal), 0);
          return {
            colunas: [
              { titulo: 'Número', largura: 60 },
              { titulo: 'Cliente', largura: 150 },
              { titulo: 'Valor', largura: 80, alinhamento: 'right' },
              { titulo: 'Status', largura: 90 },
              { titulo: 'Etapa', largura: 60 },
              { titulo: 'Data', largura: 55 },
            ],
            linhas: regs.map((p) => [p.numero, p.cliente?.nome ?? '—', money(p.valorTotal), p.status, p.etapa, dataBR(p.data)]),
            total: { rotulo: 'Total dos pedidos', valor: money(total) },
          };
        },
      },
      bonificacao: {
        area: 'vendas',
        titulo: 'Relatório de Bonificações',
        build: async (empresaId, f) => {
          const regs = await this.prisma.pedido.findMany({
            where: { empresaId, bonificacao: true, ...pedidosDaCarteira(f), ...filialEq(f), ...periodo('data', f) },
            include: { cliente: { select: { nome: true } }, itens: { select: { quantidade: true } } },
            orderBy: { data: 'desc' }, take: 1000,
          });
          const mesAno = (d: Date) => { const x = new Date(d); return `${String(x.getMonth() + 1).padStart(2, '0')}/${x.getFullYear()}`; };
          const pecasDe = (p: { itens: { quantidade: number }[] }) => p.itens.reduce((a, i) => a + i.quantidade, 0);
          const total = regs.reduce((s, p) => s + n(p.valorTotal), 0);
          const pecas = regs.reduce((s, p) => s + pecasDe(p), 0);
          return {
            colunas: [
              { titulo: 'Número', largura: 55 },
              { titulo: 'Cliente', largura: 160 },
              { titulo: 'Mês', largura: 55 },
              { titulo: 'Peças', largura: 45, alinhamento: 'right' },
              { titulo: 'Valor bonificado', largura: 90, alinhamento: 'right' },
              { titulo: 'Etapa', largura: 60 },
              { titulo: 'Data', largura: 55 },
            ],
            linhas: regs.map((p) => [p.numero, p.cliente?.nome ?? '—', mesAno(p.data), String(pecasDe(p)), money(p.valorTotal), p.etapa, dataBR(p.data)]),
            total: { rotulo: `Total bonificado · ${regs.length} pedido(s) · ${pecas} peças`, valor: money(total) },
          };
        },
      },
      ops: {
        area: 'producao',
        titulo: 'Relatório de Ordens de Produção',
        build: async (_e, f) => {
          const regs = await this.prisma.oP.findMany({ where: { ...filialEq(f), ...periodo('entregaPrev', f), ...statusEq('status', f) }, orderBy: { id: 'desc' }, take: 500 });
          return {
            colunas: [
              { titulo: 'Número', largura: 75 },
              { titulo: 'Qtd', largura: 50, alinhamento: 'right' },
              { titulo: 'Status', largura: 130 },
              { titulo: 'Progr.', largura: 55, alinhamento: 'right' },
              { titulo: 'Prioridade', largura: 80 },
              { titulo: 'Entrega', largura: 55 },
            ],
            linhas: regs.map((o) => [o.numero, String(o.quantidade), o.status, `${o.progresso}%`, o.prioridade, dataBR(o.entregaPrev)]),
          };
        },
      },
      nfs: {
        area: 'expedicao',
        titulo: 'Relatório de Notas Fiscais',
        build: async (empresaId, f) => {
          const regs = await this.prisma.notaFiscal.findMany({ where: { empresaId, ...filialEq(f), ...periodo('emitidaEm', f), ...statusEq('status', f) }, orderBy: { id: 'desc' }, take: 500 });
          const filialIds = [...new Set(regs.map((r) => r.filialId).filter((x): x is number => x != null))];
          const pedidoIds = [...new Set(regs.map((r) => r.pedidoId).filter((x): x is number => x != null))];
          const [filiais, pedidos] = await Promise.all([
            this.prisma.filial.findMany({ where: { id: { in: filialIds } } }),
            this.prisma.pedido.findMany({ where: { id: { in: pedidoIds } }, include: { cliente: true } }),
          ]);
          const fMap = new Map(filiais.map((x) => [x.id, x]));
          const pMap = new Map(pedidos.map((x) => [x.id, x]));
          let totValor = 0, totProd = 0, totBc = 0, totIcms = 0, totPis = 0, totCofins = 0;
          const linhas = regs.map((nf) => {
            const fil = nf.filialId != null ? fMap.get(nf.filialId) : undefined;
            const ped = nf.pedidoId != null ? pMap.get(nf.pedidoId) : undefined;
            const cli = ped?.cliente;
            const val = n(nf.valor);
            const prod = nf.valorProdutos != null ? n(nf.valorProdutos) : val;
            const bc = n(nf.baseIcms), icms = n(nf.valorIcms), pis = n(nf.valorPis), cof = n(nf.valorCofins);
            totValor += val; totProd += prod; totBc += bc; totIcms += icms; totPis += pis; totCofins += cof;
            return [
              fil?.nome ?? '—', fil?.cnpj ?? '—', fil?.uf ?? '—',
              cli?.nome ?? '—', cli?.cnpjCpf ?? '—', cli?.uf ?? '—',
              nf.numero, nf.cfop ?? '—', nf.natureza ?? '—', dataBR(nf.emitidaEm),
              money(prod), money(bc), money(icms), money(pis), money(cof), money(val),
            ];
          });
          linhas.push([`TOTAIS · ${regs.length} nota(s)`, '', '', '', '', '', '', '', '', '', money(totProd), money(totBc), money(totIcms), money(totPis), money(totCofins), money(totValor)]);
          return {
            colunas: [
              { titulo: 'REMETENTE', largura: 108 }, { titulo: 'CNPJ', largura: 94 }, { titulo: 'UF', largura: 24 },
              { titulo: 'DESTINATÁRIO', largura: 120 }, { titulo: 'CNPJ/CPF', largura: 94 }, { titulo: 'UF', largura: 24 },
              { titulo: 'NF', largura: 50 }, { titulo: 'CFOP', largura: 50 }, { titulo: 'NATUREZA', largura: 104 }, { titulo: 'EMISSÃO', largura: 54 },
              { titulo: 'VLR PROD.', largura: 74, alinhamento: 'right' }, { titulo: 'BASE ICMS', largura: 74, alinhamento: 'right' }, { titulo: 'ICMS', largura: 68, alinhamento: 'right' }, { titulo: 'PIS', largura: 60, alinhamento: 'right' }, { titulo: 'COFINS', largura: 64, alinhamento: 'right' }, { titulo: 'VALOR NF', largura: 78, alinhamento: 'right' },
            ],
            linhas,
          };
        },
      },
      clientes: {
        area: 'clientes',
        titulo: 'Relatório de Clientes',
        build: async (empresaId, f) => {
          const regs = await this.prisma.cliente.findMany({ where: { empresaId, ...(f.carteira ? { id: { in: f.carteira.clienteIds } } : {}), ...periodo('criadoEm', f) }, orderBy: { nome: 'asc' }, take: 500 });
          return {
            colunas: [
              { titulo: 'Nome', largura: 150 },
              { titulo: 'Cidade/UF', largura: 90 },
              { titulo: 'Segmento', largura: 90 },
              { titulo: 'CNPJ/CPF', largura: 95 },
              { titulo: 'Novo?', largura: 45 },
            ],
            linhas: regs.map((c) => [c.nome, c.cidadeUf ?? '—', c.segmento ?? '—', c.cnpjCpf ?? '—', c.clienteNovo ? 'sim' : 'não']),
          };
        },
      },
      produtos: {
        area: 'precificacao',
        titulo: 'Relatório de Produtos',
        build: async (empresaId) => {
          const regs = await this.prisma.produto.findMany({ where: { empresaId }, orderBy: { codigo: 'asc' }, take: 500 });
          return {
            colunas: [
              { titulo: 'Código', largura: 95 },
              { titulo: 'Descrição', largura: 165 },
              { titulo: 'Categoria', largura: 90 },
              { titulo: 'Cor', largura: 65 },
              { titulo: 'Preço', largura: 65, alinhamento: 'right' },
            ],
            linhas: regs.map((p) => [p.codigo, p.descricao, p.categoria, p.cor ?? '—', p.precoBase ? money(p.precoBase) : '—']),
          };
        },
      },
      materiais: {
        area: 'estoque',
        titulo: 'Relatório de Matéria-prima',
        build: async (empresaId) => {
          const regs = await this.prisma.material.findMany({ where: { empresaId }, orderBy: { codigo: 'asc' }, take: 500 });
          return {
            colunas: [
              { titulo: 'Código', largura: 95 },
              { titulo: 'Descrição', largura: 165 },
              { titulo: 'Saldo', largura: 70, alinhamento: 'right' },
              { titulo: 'Mínimo', largura: 70, alinhamento: 'right' },
              { titulo: 'Situação', largura: 75 },
            ],
            linhas: regs.map((m) => [m.codigo, m.descricao, `${n(m.saldo)} ${m.unidade}`, `${n(m.minimo)} ${m.unidade}`, n(m.saldo) < n(m.minimo) ? 'ABAIXO' : 'ok']),
          };
        },
      },
      /**
       * ESTOQUE REAL — o que está na prateleira, peça a peça, somado.
       *
       * A fonte é a UnidadeEstoque (cada etiqueta é uma peça/rolo), não a tabela
       * `Estoque`, que está vazia. Por isso este relatório é o único lugar de
       * onde dá para "extrair o estoque" e bater com o armazém.
       *
       * PRONTA-ENTREGA, no resto do sistema (portal do cliente, ficha do
       * cliente), é `em_estoque` + `reservado` — a peça reservada está na
       * prateleira, só já tem dono. O relatório mantém esse vocabulário: as
       * duas situações aparecem em colunas SEPARADAS (para saber o que está
       * livre) e o total soma as duas. Comodato está na loja do cliente e
       * quarentena está bloqueado: nenhum dos dois entra na conta.
       */
      estoque: {
        area: 'estoque',
        titulo: 'Relatório de Estoque',
        build: async (empresaId, f) => {
          const grupos = await this.prisma.unidadeEstoque.groupBy({
            by: ['tipo', 'produtoId', 'materialId', 'descricao', 'cor', 'tamanho', 'qualidade', 'status'],
            where: {
              empresaId,
              ...periodo('criadoEm', f),
              // Despachado saiu de casa: não é estoque. Sem filtro de status, o
              // relatório traz o que ainda está sob nossa responsabilidade.
              ...(f.status ? { status: f.status } : { status: { in: ['em_estoque', 'reservado', 'comodato', 'quarentena', 'aguardando_endereco'] } }),
            },
            _count: { _all: true },
            _sum: { quantidade: true },
          });

          const prodIds = [...new Set(grupos.map((g) => g.produtoId).filter((x): x is number => x != null))];
          const matIds = [...new Set(grupos.map((g) => g.materialId).filter((x): x is number => x != null))];
          const [prods, mats] = await Promise.all([
            prodIds.length ? this.prisma.produto.findMany({ where: { id: { in: prodIds } }, select: { id: true, codigo: true } }) : [],
            matIds.length ? this.prisma.material.findMany({ where: { id: { in: matIds } }, select: { id: true, codigo: true, unidade: true } }) : [],
          ]);
          const codProd = new Map(prods.map((p) => [p.id, p.codigo]));
          const codMat = new Map(mats.map((m) => [m.id, m]));

          type Linha = { codigo: string; descricao: string; cor: string; tamanho: string; qualidade: string; unidade: string; por: Record<string, number>; etiquetas: number; medida: number };
          const mapa = new Map<string, Linha>();
          for (const g of grupos) {
            const mat = g.materialId != null ? codMat.get(g.materialId) : undefined;
            const codigo = (g.produtoId != null ? codProd.get(g.produtoId) : mat?.codigo) ?? '—';
            const chaveLinha = [codigo, g.descricao, g.cor ?? '', g.tamanho ?? '', g.qualidade].join('|');
            const atual = mapa.get(chaveLinha) ?? {
              codigo, descricao: g.descricao, cor: g.cor ?? '—', tamanho: g.tamanho ?? '—',
              qualidade: g.qualidade === 'segunda' ? '2ª linha' : '1ª',
              unidade: mat?.unidade ?? 'UN', por: {}, etiquetas: 0, medida: 0,
            };
            atual.por[g.status] = (atual.por[g.status] ?? 0) + g._count._all;
            atual.etiquetas += g._count._all;
            atual.medida += Number(g._sum.quantidade ?? 0);
            mapa.set(chaveLinha, atual);
          }

          const linhas = [...mapa.values()].sort((a, b) =>
            a.descricao.localeCompare(b.descricao) || a.cor.localeCompare(b.cor) || a.tamanho.localeCompare(b.tamanho),
          );
          const livre = linhas.reduce((s, l) => s + (l.por.em_estoque ?? 0), 0);
          const reservado = linhas.reduce((s, l) => s + (l.por.reservado ?? 0), 0);
          const q = (n: number) => (n > 0 ? String(n) : '—');

          return {
            colunas: [
              { titulo: 'Código', largura: 68 },
              { titulo: 'Descrição', largura: 140 },
              { titulo: 'Cor', largura: 58 },
              { titulo: 'Tamanho', largura: 36 },
              { titulo: 'Qualidade', largura: 46 },
              { titulo: 'Em estoque', largura: 50, alinhamento: 'right' },
              { titulo: 'Reservado', largura: 46, alinhamento: 'right' },
              { titulo: 'Comodato', largura: 46, alinhamento: 'right' },
              { titulo: 'Quarentena', largura: 50, alinhamento: 'right' },
              { titulo: 'Sem endereço', largura: 48, alinhamento: 'right' },
              { titulo: 'Etiquetas', largura: 44, alinhamento: 'right' },
              { titulo: 'Medida', largura: 50, alinhamento: 'right' },
            ] as Coluna[],
            linhas: linhas.map((l) => [
              l.codigo, l.descricao, l.cor, l.tamanho, l.qualidade,
              q(l.por.em_estoque ?? 0), q(l.por.reservado ?? 0), q(l.por.comodato ?? 0),
              q(l.por.quarentena ?? 0), q(l.por.aguardando_endereco ?? 0),
              String(l.etiquetas),
              l.medida > 0 ? `${l.medida.toFixed(2).replace('.', ',')} ${l.unidade}` : '—',
            ]),
            total: {
              rotulo: `Pronta-entrega (em estoque + reservado) · ${linhas.length} item(ns)`,
              valor: `${livre + reservado} peça(s) · ${livre} livre(s)`,
            },
          };
        },
      },
      compras: {
        area: 'compras',
        titulo: 'Relatório de Ordens de Compra',
        build: async (_e, f) => {
          const regs = await this.prisma.ordemCompra.findMany({ where: { ...filialEq(f), ...periodo('previsao', f), ...statusEq('status', f) }, orderBy: { id: 'desc' }, take: 500, include: { fornecedor: { select: { nome: true } } } });
          const total = regs.reduce((s, o) => s + n(o.valor), 0);
          return {
            colunas: [
              { titulo: 'Número', largura: 65 },
              { titulo: 'Material', largura: 150 },
              { titulo: 'Qtd', largura: 55, alinhamento: 'right' },
              { titulo: 'Valor', largura: 75, alinhamento: 'right' },
              { titulo: 'Fornecedor', largura: 95 },
              { titulo: 'Status', largura: 55 },
            ],
            linhas: regs.map((o) => [o.numero, o.descricao, `${n(o.quantidade)} ${o.unidade}`, money(o.valor), o.fornecedor?.nome ?? '—', o.status]),
            total: { rotulo: 'Total em compras', valor: money(total) },
          };
        },
      },
      expedicoes: {
        area: 'expedicao',
        titulo: 'Relatório de Expedições',
        build: async (_e, f) => {
          const regs = await this.prisma.expedicao.findMany({ where: { ...periodo('data', f), ...statusEq('status', f) }, orderBy: { id: 'desc' }, take: 500 });
          return {
            colunas: [
              { titulo: 'Número', largura: 75 },
              { titulo: 'Status', largura: 85 },
              { titulo: 'NF', largura: 75 },
              { titulo: 'Transportadora', largura: 120 },
              { titulo: 'Peças', largura: 45, alinhamento: 'right' },
              { titulo: 'Data', largura: 55 },
            ],
            linhas: regs.map((e) => [e.numero, e.status, e.nf ?? '—', e.transportadora ?? '—', String(e.pecas), dataBR(e.data)]),
          };
        },
      },
      receber: {
        area: 'receber',
        titulo: 'Relatório de Contas a Receber',
        build: async (empresaId, f) => {
          // O status GRAVADO envelhece: um título de 31/10 ainda dizia "a_vencer" em
          // 30/11, enquanto a tela mostrava "vencida". O relatório usa o status do
          // dia (mesma regra da tela) — para mostrar e para filtrar.
          const dia = ['a_vencer', 'vencendo', 'vencida'].includes(f.status ?? '') ? f.status : undefined;
          const filtroStatus = dia ? { status: { not: 'pago' as const } } : statusEq('status', f);
          const brutos = await this.prisma.contaReceber.findMany({
            where: { empresaId, ...filialEq(f), ...(f.clienteId ? { clienteId: Number(f.clienteId) } : {}), ...periodo('vencimento', f), ...filtroStatus },
            orderBy: { vencimento: 'asc' },
            take: 2000,
          });
          const regs = brutos
            .map((c) => ({ ...c, status: calcularStatusTitulo(c.valor, c.pago, c.vencimento) }))
            .filter((c) => !dia || c.status === dia)
            .slice(0, 500);
          // Título sem o nome do cliente e sem a NF não serve para cobrar ninguém.
          // ContaReceber não tem relação declarada com Cliente/NotaFiscal: busca em lote.
          const clis = await this.prisma.cliente.findMany({ where: { id: { in: [...new Set(regs.map((c) => c.clienteId))] } }, select: { id: true, nome: true, fantasia: true } });
          const nomeCli = new Map(clis.map((c) => [c.id, c.fantasia || c.nome]));
          const nfIds = [...new Set(regs.map((c) => c.notaFiscalId).filter((x): x is number => !!x))];
          const nfs = nfIds.length ? await this.prisma.notaFiscal.findMany({ where: { id: { in: nfIds } }, select: { id: true, numero: true } }) : [];
          const numNf = new Map(nfs.map((x) => [x.id, x.numero]));
          const aberto = regs.filter((c) => c.status !== 'pago').reduce((s, c) => s + (n(c.valor) - n(c.pago)), 0);
          const totJuros = regs.reduce((s, c) => s + n(c.juros), 0);
          // Oito colunas num A4 em pé: sem o "R$" em cada célula (vai no título) o
          // valor e a data cabem numa linha só — com ele, quebravam no meio.
          const num = (v: unknown) => n(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          return {
            colunas: [
              { titulo: 'Cliente', largura: 104 },
              { titulo: 'NF / Doc.', largura: 54 },
              { titulo: 'Venc.', largura: 60 },
              { titulo: 'Valor R$', largura: 56, alinhamento: 'right' },
              { titulo: 'Pago R$', largura: 55, alinhamento: 'right' },
              { titulo: 'Juros R$', largura: 42, alinhamento: 'right' },
              { titulo: 'Saldo R$', largura: 56, alinhamento: 'right' },
              { titulo: 'Status', largura: 60 },
            ],
            linhas: regs.map((c) => [
              nomeCli.get(c.clienteId) ?? `Cliente ${c.clienteId}`,
              (c.notaFiscalId ? numNf.get(c.notaFiscalId) : null) ?? c.documento ?? '—',
              dataBR(c.vencimento), num(c.valor), num(c.pago), num(c.juros), num(n(c.valor) - n(c.pago)), c.status.replace('_', ' '),
            ]),
            total: { rotulo: `Saldo a receber (aberto)${totJuros > 0 ? ` · Juros recebidos ${money(totJuros)}` : ''}`, valor: money(aberto) },
          };
        },
      },
      pagar: {
        area: 'pagar',
        titulo: 'Relatório de Contas a Pagar',
        build: async (empresaId, f) => {
          const regs = await this.prisma.contaPagar.findMany({ where: { empresaId, ...filialEq(f), ...periodo('vencimento', f), ...statusEq('status', f) }, orderBy: { vencimento: 'asc' }, take: 500 });
          const aberto = regs.filter((c) => c.status !== 'pago').reduce((s, c) => s + (n(c.valor) - n(c.pago)), 0);
          const totJuros = regs.reduce((s, c) => s + n(c.juros), 0);
          return {
            colunas: [
              { titulo: 'Categoria', largura: 100 },
              { titulo: 'Vencimento', largura: 72 },
              { titulo: 'Valor', largura: 80, alinhamento: 'right' },
              { titulo: 'Pago', largura: 76, alinhamento: 'right' },
              { titulo: 'Juros', largura: 72, alinhamento: 'right' },
              { titulo: 'Saldo', largura: 80, alinhamento: 'right' },
              { titulo: 'Status', largura: 55 },
            ],
            linhas: regs.map((c) => [c.categoria, dataBR(c.vencimento), money(c.valor), money(c.pago), money(c.juros), money(n(c.valor) - n(c.pago)), c.status]),
            total: { rotulo: `Saldo a pagar (aberto)${totJuros > 0 ? ` · Juros pagos ${money(totJuros)}` : ''}`, valor: money(aberto) },
          };
        },
      },
      comissoes: {
        area: 'comissoes',
        titulo: 'Relatório de Comissões',
        build: async (empresaId, f) => {
          const regs = await this.prisma.comissao.findMany({ where: { empresaId, ...(f.carteira ? { vendedor: { equals: f.carteira.nome, mode: 'insensitive' as const } } : {}), ...statusEq('statusPgto', f) }, orderBy: { id: 'desc' }, take: 500 });
          const total = regs.filter((c) => c.statusPgto !== 'Pago').reduce((s, c) => s + n(c.comissao), 0);
          return {
            colunas: [
              { titulo: 'Representante', largura: 140 },
              { titulo: 'Valor Venda', largura: 100, alinhamento: 'right' },
              { titulo: 'Comissão', largura: 100, alinhamento: 'right' },
              { titulo: 'Base', largura: 90 },
              { titulo: 'Status', largura: 90 },
            ],
            linhas: regs.map((c) => [
              c.vendedor, money(c.valorVenda), money(c.comissao),
              c.baseImposto === 'bruto' ? 'Com imposto' : c.baseImposto === 'liquido' ? 'Sem imposto' : '—',
              c.statusPgto,
            ]),
            total: { rotulo: 'Comissões a pagar', valor: money(total) },
          };
        },
      },
    };
  }
}
