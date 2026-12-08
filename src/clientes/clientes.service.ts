import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Cliente, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateClienteDto } from './dto/create-cliente.dto';
import { UpdateClienteDto } from './dto/update-cliente.dto';
import { AuthUser } from '../auth/auth.types';
import { ehVendedor, escopoCarteira } from '../common/rbac/carteira';
import { LookupService } from '../lookup/lookup.service';

/** Campos fiscais que a NF-e exige do destinatário (mesma regra do nfe.service). */
const FALTAM_NFE: Array<[keyof Cliente, string]> = [
  ['cnpjCpf', 'CNPJ/CPF'],
  ['municipio', 'município'],
  ['uf', 'UF'],
  ['cep', 'CEP'],
];

@Injectable()
export class ClientesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lookup: LookupService,
  ) {}

  /**
   * Completa o cadastro FISCAL do cliente a partir do CNPJ dele (Receita).
   *
   * Sem endereço fiscal a NF-e não sai — a emissão para em "Dados fiscais
   * incompletos para emissão real: Endereço fiscal do cliente". Digitar
   * município, UF, CEP e código IBGE à mão em cada cliente é onde nasce o IBGE
   * trocado, e IBGE errado é rejeição na SEFAZ.
   *
   * Campo JÁ preenchido não é sobrescrito, salvo pedido explícito: o que alguém
   * conferiu vale mais que uma consulta automática. A inscrição estadual não vem
   * da Receita e continua em branco — IE não se inventa.
   *
   * O código IBGE do município vem pelo CEP (o lookup de CNPJ não traz).
   */
  async completarFiscal(id: number, empresaId: number, sobrescrever = false, user?: AuthUser) {
    const cliente = await this.findOne(id, empresaId, user); // vendedor: só da carteira dele
    const doc = String(cliente.cnpjCpf ?? '').replace(/\D/g, '');
    if (doc.length !== 14) {
      throw new BadRequestException(
        doc.length === 11
          ? 'Este cliente é pessoa física (CPF) — a consulta à Receita só vale para CNPJ. Preencha o endereço fiscal à mão.'
          : 'Cliente sem CNPJ cadastrado. Informe o CNPJ antes de buscar os dados na Receita.',
      );
    }

    const d = await this.lookup.cnpj(doc);
    const patch: Record<string, string> = {};
    const preenchidos: string[] = [];
    const por = (campo: keyof Cliente, valor: string | undefined | null, rotulo: string) => {
      const v = String(valor ?? '').trim();
      if (!v) return;
      if (sobrescrever || !String(cliente[campo] ?? '').trim()) { patch[campo as string] = v; preenchidos.push(rotulo); }
    };
    por('logradouro', d.logradouro, 'logradouro');
    por('numeroEndereco', d.numero, 'número');
    por('bairro', d.bairro, 'bairro');
    por('municipio', d.municipio, 'município');
    por('uf', d.uf ? d.uf.toUpperCase() : '', 'UF');
    por('cep', d.cep, 'CEP');
    por('telefone', d.telefone, 'telefone');
    por('email', d.email, 'e-mail');
    if (d.municipio && d.uf) por('cidadeUf', `${d.municipio}/${d.uf}`, 'cidade/UF');
    if (!String(cliente.nome ?? '').trim()) por('nome', d.razaoSocial, 'razão social');
    if (!String(cliente.fantasia ?? '').trim()) por('fantasia', d.nomeFantasia, 'nome fantasia');

    // Código IBGE: só o CEP devolve. É ele que a SEFAZ confere no destinatário.
    const cep = String(patch['cep'] ?? cliente.cep ?? '').replace(/\D/g, '');
    if (cep.length === 8 && (sobrescrever || !String(cliente.codMunicipio ?? '').trim())) {
      const e = await this.lookup.cep(cep).catch(() => null);
      if (e?.codMunicipio) { patch['codMunicipio'] = e.codMunicipio; preenchidos.push('código IBGE'); }
    }

    const atualizado = Object.keys(patch).length
      ? await this.prisma.cliente.update({ where: { id }, data: patch })
      : cliente;
    const faltam = FALTAM_NFE.filter(([c]) => !String(atualizado[c] ?? '').trim()).map(([, r]) => r);

    return {
      cliente: atualizado,
      preenchidos,
      situacao: d.situacao || null,
      faltam,
      mensagem: preenchidos.length
        ? `Cadastro completado pela Receita: ${preenchidos.join(', ')}.`
        : 'Nada a completar — os dados fiscais já estavam preenchidos.',
      avisoIe: !String(atualizado.inscricaoEstadual ?? '').trim()
        ? 'A inscrição estadual não vem da Receita. Se o cliente for contribuinte de ICMS, preencha a IE antes de emitir.'
        : null,
    };
  }

  /** `user` presente => aplica a carteira do vendedor (os demais perfis veem tudo). */
  async findAll(empresaId: number, user?: AuthUser) {
    const esc = user ? await escopoCarteira(this.prisma, user) : { limitado: false, clienteIds: [] as number[] };
    return this.prisma.cliente.findMany({
      where: esc.limitado ? { empresaId, id: { in: esc.clienteIds } } : { empresaId },
      orderBy: { id: 'asc' },
      include: {
        consultasCredito: { orderBy: { consultadoEm: 'desc' }, take: 1 },
        unidades: { orderBy: { nome: 'asc' } },
      },
    });
  }

  /**
   * Cadastro de representantes: carteira de clientes por representante, com
   * faturamento (pedidos aprovados) e ranking — quantos representantes, quantos
   * clientes cada um tem, quem vende mais e qual cliente de cada um compra mais.
   */
  async representantes(empresaId: number) {
    const [clientes, pedidos] = await Promise.all([
      this.prisma.cliente.findMany({
        where: { empresaId },
        select: { id: true, nome: true, fantasia: true, representante: true, comissaoPercent: true, comissaoComImposto: true, cidadeUf: true },
      }),
      this.prisma.pedido.findMany({
        where: { empresaId, etapa: { notIn: ['orcamento', 'cancelado'] } },
        select: { clienteId: true, valorTotal: true },
      }),
    ]);
    const fat = new Map<number, { valor: number; pedidos: number }>();
    for (const p of pedidos) {
      const cur = fat.get(p.clienteId) ?? { valor: 0, pedidos: 0 };
      cur.valor += Number(p.valorTotal); cur.pedidos++; fat.set(p.clienteId, cur);
    }
    const norm = (s: string | null | undefined) => (s ?? '').trim();
    const grupos = new Map<string, Array<Record<string, unknown>>>();
    for (const c of clientes) {
      const repNome = norm(c.representante);
      const chave = repNome || '— Sem representante —';
      const f = fat.get(c.id) ?? { valor: 0, pedidos: 0 };
      const cli = {
        id: c.id, nome: c.fantasia || c.nome, cidadeUf: c.cidadeUf ?? null,
        representante: repNome,
        comissaoPercent: c.comissaoPercent != null ? Number(c.comissaoPercent) : null,
        comImposto: !!c.comissaoComImposto,
        faturamento: Number(f.valor.toFixed(2)), pedidos: f.pedidos,
      };
      let arr = grupos.get(chave); if (!arr) { arr = []; grupos.set(chave, arr); }
      arr.push(cli);
    }
    const representantes = [...grupos.entries()].map(([nome, cls]) => {
      cls.sort((a, b) => (b.faturamento as number) - (a.faturamento as number));
      const faturamento = Number(cls.reduce((s, c) => s + (c.faturamento as number), 0).toFixed(2));
      const topCli = cls.find((c) => (c.faturamento as number) > 0) as { nome?: string; faturamento?: number } | undefined;
      return {
        nome, semRep: nome.startsWith('—'), qtdClientes: cls.length, faturamento,
        topCliente: topCli?.nome ?? null, topClienteValor: topCli?.faturamento ?? 0,
        clientes: cls,
      };
    }).sort((a, b) => Number(a.semRep) - Number(b.semRep) || b.faturamento - a.faturamento);
    return {
      totalRepresentantes: representantes.filter((r) => !r.semRep).length,
      totalClientes: clientes.length,
      clientesComRep: clientes.filter((c) => norm(c.representante)).length,
      representantes,
    };
  }

  async findOne(id: number, empresaId: number, user?: AuthUser): Promise<Cliente> {
    const cliente = await this.prisma.cliente.findUnique({ where: { id }, include: { unidades: { orderBy: { nome: 'asc' } } } });
    if (!cliente || cliente.empresaId !== empresaId) {
      throw new NotFoundException(`Cliente ${id} não encontrado.`);
    }
    // Vendedor não abre a ficha de cliente que não é da carteira dele — e o erro é
    // o mesmo "não encontrado", para não revelar que o cliente existe.
    if (user) {
      const esc = await escopoCarteira(this.prisma, user);
      if (esc.limitado && !esc.clienteIds.includes(id)) throw new NotFoundException(`Cliente ${id} não encontrado.`);
    }
    return cliente;
  }

  /** Ficha/extrato do cliente: orçamentos, pedidos e NFs (quantidades + valores). */
  async resumo(id: number, empresaId: number, acesso?: string, user?: AuthUser) {
    const cliente = await this.findOne(id, empresaId, user); // mesma trava de carteira da ficha
    const pedidos = await this.prisma.pedido.findMany({
      where: { empresaId, clienteId: id },
      select: { id: true, numero: true, etapa: true, status: true, valorTotal: true, data: true },
      orderBy: { id: 'desc' },
    });
    const orc = pedidos.filter((p) => p.etapa === 'orcamento');
    const ped = pedidos.filter((p) => p.etapa !== 'orcamento');
    const somaP = (arr: typeof pedidos) => Number(arr.reduce((s, p) => s + Number(p.valorTotal), 0).toFixed(2));

    const pedidoIds = pedidos.map((p) => p.id);
    const exps = pedidoIds.length
      ? await this.prisma.expedicao.findMany({ where: { pedidoId: { in: pedidoIds } }, select: { id: true } })
      : [];
    const expIds = exps.map((e) => e.id);
    const notas = pedidoIds.length
      ? await this.prisma.notaFiscal.findMany({
          where: { empresaId, OR: [{ pedidoId: { in: pedidoIds } }, ...(expIds.length ? [{ expedicaoId: { in: expIds } }] : [])] },
          select: { id: true, numero: true, serie: true, status: true, valor: true, cfop: true, chave: true, tipo: true, provedor: true, emitidaEm: true },
          orderBy: { id: 'desc' },
        })
      : [];
    const notasValidas = notas.filter((n) => ['autorizada', 'simulada', 'pendente'].includes(n.status));

    // Faturamento por mês (últimos 12), a partir das NFs válidas.
    const porMes = new Map<string, number>();
    for (const n of notasValidas) {
      const d = new Date(n.emitidaEm);
      const mes = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      porMes.set(mes, (porMes.get(mes) ?? 0) + Number(n.valor));
    }
    const faturamentoMensal = [...porMes.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-12)
      .map(([mes, valor]) => ({ mes, valor: Number(valor.toFixed(2)) }));

    // ===== Estoque pronta-entrega do cliente + LOCALIZAÇÃO (onde está) =====
    const orsProd: Array<Record<string, unknown>> = [{ clienteId: id }];
    if (cliente.grupo && cliente.grupo.trim()) orsProd.push({ clienteGrupo: cliente.grupo.trim() });
    const produtosCli = await this.prisma.produto.findMany({
      where: { empresaId, OR: orsProd },
      select: { id: true, codigo: true, descricao: true, cor: true },
    });
    const prodCliIds = produtosCli.map((p) => p.id);
    const unidades = prodCliIds.length
      ? await this.prisma.unidadeEstoque.findMany({
          where: { empresaId, produtoId: { in: prodCliIds }, status: { in: ['em_estoque', 'reservado'] } },
          select: { produtoId: true, tamanho: true, cor: true, coluna: true, andar: true, caixaMaster: true, qualidade: true, defeito: true },
        })
      : [];
    const pmap = new Map(produtosCli.map((p) => [p.id, p]));
    const grpEstoque = new Map<number, { total: number; segunda: number; defeitos: Set<string>; tamanhos: Map<string, number>; locais: Map<string, number> }>();
    for (const u of unidades) {
      const pid = u.produtoId as number;
      const g = grpEstoque.get(pid) ?? { total: 0, segunda: 0, defeitos: new Set<string>(), tamanhos: new Map(), locais: new Map() };
      // Segunda linha conta à parte: o total da ficha é o que pode sair como primeira.
      if (u.qualidade === 'segunda') {
        g.segunda++;
        if (u.defeito) g.defeitos.add(u.defeito);
        grpEstoque.set(pid, g);
        continue;
      }
      g.total++;
      const t = (u.tamanho || '—').toUpperCase();
      g.tamanhos.set(t, (g.tamanhos.get(t) ?? 0) + 1);
      const local = `Col ${u.coluna || '—'} · And ${u.andar != null ? u.andar : '—'} · Cx ${u.caixaMaster || '—'}`;
      g.locais.set(local, (g.locais.get(local) ?? 0) + 1);
      grpEstoque.set(pid, g);
    }
    const estoqueItens = [...grpEstoque.entries()].map(([pid, g]) => {
      const p = pmap.get(pid);
      return {
        codigo: p?.codigo ?? '', descricao: p?.descricao ?? '', cor: p?.cor ?? null, total: g.total,
        segunda: g.segunda, defeitos: [...g.defeitos].sort(),
        tamanhos: [...g.tamanhos.entries()].map(([tamanho, qtd]) => ({ tamanho, qtd })),
        locais: [...g.locais.entries()].map(([local, qtd]) => ({ local, qtd })).sort((a, b) => b.qtd - a.qtd),
      };
    }).filter((i) => i.total > 0 || i.segunda > 0).sort((a, b) => b.total - a.total);
    const estoqueTotal = estoqueItens.reduce((s, i) => s + i.total, 0);
    const estoqueSegunda = estoqueItens.reduce((s, i) => s + i.segunda, 0);

    // ===== Financeiro do cliente: a receber (aberto), recebido (pago) e vencido =====
    const hoje0 = new Date();
    hoje0.setHours(0, 0, 0, 0);
    const titulos = await this.prisma.contaReceber.findMany({
      where: { empresaId, clienteId: id },
      select: { id: true, valor: true, pago: true, vencimento: true, notaFiscalId: true, documento: true },
      orderBy: { vencimento: 'asc' },
    });
    const nfIdsTit = [...new Set(titulos.map((t) => t.notaFiscalId).filter((x): x is number => x != null))];
    const nfsTit = nfIdsTit.length
      ? await this.prisma.notaFiscal.findMany({ where: { id: { in: nfIdsTit } }, select: { id: true, numero: true } })
      : [];
    const nfMapTit = new Map(nfsTit.map((n) => [n.id, n.numero]));
    let aReceber = 0;
    let recebido = 0;
    let vencido = 0;
    const listaTitulos = titulos.map((t) => {
      const saldo = Number((Number(t.valor) - Number(t.pago)).toFixed(2));
      recebido += Number(t.pago);
      const atrasado = saldo > 0.005 && new Date(t.vencimento) < hoje0;
      if (saldo > 0.005) { aReceber += saldo; if (atrasado) vencido += saldo; }
      const st = saldo <= 0.005 ? 'pago' : atrasado ? 'vencida' : 'a_vencer';
      return {
        id: t.id,
        nf: (t.notaFiscalId ? nfMapTit.get(t.notaFiscalId) : null) ?? t.documento ?? null,
        vencimento: t.vencimento,
        valor: Number(t.valor),
        pago: Number(t.pago),
        saldo,
        status: st,
      };
    });

    // Logins do Portal do Cliente — um por comprador. Cada login é a assinatura nos Logs
    // (quem baixou a NF, quem mandou reposição), então mostramos o último uso de cada um.
    // Dado de acesso: só o admin enxerga.
    let acessosPortal: {
      id: number; nome: string; usuario: string; ativo: boolean; bloqueado: boolean;
      criadoEm: Date; ultimoUso: Date | null; ultimaAcao: string | null;
    }[] | null = null;
    if (acesso === 'total') {
      const logins = await this.prisma.usuario.findMany({
        where: { empresaId, acesso: 'cliente', clienteId: id },
        select: { id: true, nome: true, usuario: true, ativo: true, bloqueado: true, criadoEm: true },
        orderBy: { id: 'asc' },
      });
      const nomes = logins.map((u) => u.usuario);
      const ultimos = nomes.length
        ? await this.prisma.log.findMany({
            where: { usuario: { in: nomes } },
            select: { usuario: true, acao: true, timestamp: true },
            orderBy: { id: 'desc' },
            take: 500,
          })
        : [];
      const porLogin = new Map<string, { acao: string; timestamp: Date }>();
      for (const l of ultimos) if (!porLogin.has(l.usuario)) porLogin.set(l.usuario, { acao: l.acao, timestamp: l.timestamp });
      acessosPortal = logins.map((u) => ({
        ...u,
        ultimoUso: porLogin.get(u.usuario)?.timestamp ?? null,
        ultimaAcao: porLogin.get(u.usuario)?.acao ?? null,
      }));
    }

    // UNIDADES/FILIAIS do cliente. Cada uma tem CNPJ próprio e é ela que vira o
    // destinatário da NF-e quando o pedido aponta para a unidade — por isso a ficha
    // mostra os dados fiscais e avisa o que falta para faturar nela.
    const filiais = await this.prisma.clienteUnidade.findMany({
      where: { clienteId: id },
      orderBy: { nome: 'asc' },
    });
    const pedidosPorUnidade = filiais.length
      ? await this.prisma.pedido.groupBy({
          by: ['clienteUnidadeId'],
          where: { clienteId: id, clienteUnidadeId: { not: null } },
          _count: { _all: true },
          _sum: { valorTotal: true },
        })
      : [];
    const movPorUni = new Map(pedidosPorUnidade.map((g) => [g.clienteUnidadeId as number, g]));
    const semUnidade = filiais.length
      ? await this.prisma.pedido.count({ where: { clienteId: id, clienteUnidadeId: null } })
      : 0;
    /**
     * O que a NF-e REALMENTE exige do destinatário (ver nfe.service `faltaEnd`):
     * logradouro, número, bairro, município, UF e CEP — o código IBGE NÃO entra,
     * e o CNPJ da unidade é o que a distingue da matriz.
     * Cada campo vazio na unidade CAI DE VOLTA no cliente-mãe (`uni.x ?? cliente.x`),
     * então só é problema quando falta nos dois. Sem isso o aviso apontaria falha
     * em unidade que fatura normalmente.
     */
    const herda = (campo: 'logradouro' | 'numeroEndereco' | 'bairro' | 'municipio' | 'uf' | 'cep', u: { [k: string]: unknown }) =>
      String(u[campo] ?? '').trim() || String((cliente as unknown as Record<string, unknown>)[campo] ?? '').trim();
    const ENDERECO = ['logradouro', 'numeroEndereco', 'bairro', 'municipio', 'uf', 'cep'] as const;

    return {
      // `grupo` vai junto p/ o atalho "novo produto deste cliente" já nascer com o
      // grupo preenchido — é o campo que amarra o produto ao cliente no catálogo.
      cliente: { id: cliente.id, nome: cliente.fantasia || cliente.nome, razao: cliente.nome, grupo: cliente.grupo },
      unidades: filiais.map((u) => {
        const mov = movPorUni.get(u.id);
        const falta = [
          ...(String(u.cnpjCpf ?? '').trim() ? [] : ['cnpjCpf']),
          ...ENDERECO.filter((c) => !herda(c, u as unknown as Record<string, unknown>)),
        ];
        return {
          id: u.id,
          nome: u.nome,
          cnpjCpf: u.cnpjCpf,
          inscricaoEstadual: u.inscricaoEstadual,
          indicadorIE: u.indicadorIE,
          endereco: [u.logradouro, u.numeroEndereco, u.bairro].filter(Boolean).join(', ') || null,
          cidadeUf: u.municipio && u.uf ? `${u.municipio}/${u.uf}` : null,
          cep: u.cep,
          email: u.email,
          pedidos: mov?._count._all ?? 0,
          valor: Number(mov?._sum.valorTotal ?? 0),
          // O que impede de emitir NF-e para esta unidade (vazio = pronta).
          faltaParaNfe: falta,
        };
      }),
      // Pedidos que ficaram na matriz, sem unidade — útil quando o cliente tem filiais.
      pedidosSemUnidade: semUnidade,
      acessosPortal,
      orcamentos: { qtd: orc.length, valor: somaP(orc) },
      pedidos: { qtd: ped.length, valor: somaP(ped) },
      estoque: { totalPecas: estoqueTotal, totalSegunda: estoqueSegunda, itens: estoqueItens },
      nfs: {
        qtd: notas.length,
        validas: notasValidas.length,
        valor: Number(notasValidas.reduce((s, n) => s + Number(n.valor), 0).toFixed(2)),
      },
      financeiro: {
        aReceber: Number(aReceber.toFixed(2)),
        recebido: Number(recebido.toFixed(2)),
        vencido: Number(vencido.toFixed(2)),
        titulos: listaTitulos,
      },
      produtos: produtosCli.map((p) => ({ id: p.id, codigo: p.codigo, descricao: p.descricao, cor: p.cor })),
      faturamentoMensal,
      listaPedidos: pedidos.map((p) => ({ id: p.id, numero: p.numero, etapa: p.etapa, status: p.status, valor: Number(p.valorTotal), data: p.data })),
      listaNfs: notas.map((n) => ({ id: n.id, numero: n.numero, serie: n.serie, status: n.status, valor: Number(n.valor), cfop: n.cfop, chave: n.chave, tipo: n.tipo, provedor: n.provedor, emitidaEm: n.emitidaEm })),
    };
  }

  /**
   * CLIENTE NOVO DE VENDEDOR NASCE NA CARTEIRA DELE.
   *
   * A carteira é derivada de `Cliente.representante` (ver `carteira.ts`). Até
   * dez/2026 o cadastro gravava só o que vinha no formulário: a Sabrina cadastrou
   * um cliente, o campo Representante ficou em branco, e o cliente sumiu — não
   * entrava na carteira, então nem ela, que acabara de criá-lo, conseguia abrir.
   * Para o perfil `vendedor` o representante é ELE, e não é escolha do formulário
   * (senão daria para cadastrar cliente na carteira do colega).
   */
  create(dto: CreateClienteDto, empresaId: number, user?: AuthUser): Promise<Cliente> {
    const vendedor = !!user && ehVendedor(user);
    const representante = vendedor ? (user as AuthUser).nome : dto.representante;
    return this.prisma.cliente.create({
      data: {
        empresaId,
        nome: dto.nome,
        fantasia: dto.fantasia,
        grupo: dto.grupo,
        cnpjCpf: dto.cnpjCpf,
        contato: dto.contato,
        telefone: dto.telefone,
        email: dto.email,
        cidadeUf: dto.cidadeUf,
        segmento: dto.segmento,
        representante,
        // % e base da comissão são definidos pela administração — o vendedor não
        // escolhe a própria comissão ao cadastrar o cliente.
        comissaoPercent: vendedor ? undefined : (dto.comissaoPercent ?? undefined),
        comissaoComImposto: vendedor ? undefined : (dto.comissaoComImposto ?? undefined),
        clienteNovo: dto.clienteNovo ?? true,
        obs: dto.obs,
        ...this.dadosFiscais(dto),
        ...(dto.unidades ? { unidades: { create: dto.unidades.map((u) => this.dadosUnidade(u)) } } : {}),
      },
      include: { unidades: { orderBy: { nome: 'asc' } } },
    });
  }

  async update(id: number, dto: UpdateClienteDto, empresaId: number, user?: AuthUser): Promise<Cliente> {
    // `user` => o vendedor só edita cliente da carteira dele (findOne barra o resto)
    // e NÃO troca o representante: passar a conta para outro é do administrador.
    await this.findOne(id, empresaId, user);
    const vendedor = !!user && ehVendedor(user);
    // unidades: quando enviadas, substituem a lista inteira (apaga e recria).
    const trocaUnidades = Array.isArray(dto.unidades);
    return this.prisma.cliente.update({
      where: { id },
      data: {
        nome: dto.nome,
        fantasia: dto.fantasia,
        grupo: dto.grupo,
        cnpjCpf: dto.cnpjCpf,
        contato: dto.contato,
        telefone: dto.telefone,
        email: dto.email,
        cidadeUf: dto.cidadeUf,
        segmento: dto.segmento,
        representante: vendedor ? undefined : dto.representante,
        // Idem o % e a base da comissão: o vendedor não altera o que ele mesmo recebe.
        comissaoPercent: vendedor ? undefined : (dto.comissaoPercent ?? undefined),
        comissaoComImposto: vendedor ? undefined : (dto.comissaoComImposto ?? undefined),
        clienteNovo: dto.clienteNovo,
        obs: dto.obs,
        padraoEntrega:
          dto.padraoEntrega === undefined
            ? undefined
            : !dto.padraoEntrega || Object.keys(dto.padraoEntrega).length === 0
              ? Prisma.JsonNull
              : (dto.padraoEntrega as Prisma.InputJsonValue),
        ...this.dadosFiscais(dto),
        ...(trocaUnidades ? { unidades: { deleteMany: {}, create: (dto.unidades ?? []).map((u) => this.dadosUnidade(u)) } } : {}),
      },
      include: { unidades: { orderBy: { nome: 'asc' } } },
    });
  }

  /** Campos de uma unidade/filial do cliente. */
  private dadosUnidade(u: NonNullable<CreateClienteDto['unidades']>[number]) {
    return {
      nome: u.nome,
      cnpjCpf: u.cnpjCpf,
      email: u.email,
      inscricaoEstadual: u.inscricaoEstadual,
      indicadorIE: u.indicadorIE,
      logradouro: u.logradouro,
      numeroEndereco: u.numeroEndereco,
      bairro: u.bairro,
      municipio: u.municipio,
      codMunicipio: u.codMunicipio,
      uf: u.uf,
      cep: u.cep,
    };
  }

  async remove(id: number, empresaId: number, user?: AuthUser): Promise<{ removido: true; id: number }> {
    await this.findOne(id, empresaId, user); // vendedor não apaga cliente de outra carteira
    const [pedidos, titulos, medidas] = await Promise.all([
      this.prisma.pedido.count({ where: { clienteId: id } }),
      this.prisma.contaReceber.count({ where: { clienteId: id } }),
      this.prisma.medida.count({ where: { clienteId: id } }),
    ]);
    const b: string[] = [];
    if (pedidos) b.push(`${pedidos} pedido(s)`);
    if (titulos) b.push(`${titulos} título(s) a receber`);
    if (medidas) b.push(`${medidas} ficha(s) de medidas`);
    if (b.length) throw new ConflictException(`Não é possível excluir: cliente vinculado a ${b.join(', ')}.`);
    await this.prisma.cliente.delete({ where: { id } });
    return { removido: true, id };
  }

  /** Campos fiscais do destinatário presentes no DTO. */
  private dadosFiscais(dto: CreateClienteDto | UpdateClienteDto) {
    return {
      inscricaoEstadual: dto.inscricaoEstadual,
      indicadorIE: dto.indicadorIE,
      logradouro: dto.logradouro,
      numeroEndereco: dto.numeroEndereco,
      bairro: dto.bairro,
      municipio: dto.municipio,
      codMunicipio: dto.codMunicipio,
      uf: dto.uf,
      cep: dto.cep,
    };
  }
}
