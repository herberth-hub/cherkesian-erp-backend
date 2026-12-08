import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Fornecedor, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateFornecedorDto } from './dto/create-fornecedor.dto';
import { UpdateFornecedorDto } from './dto/update-fornecedor.dto';
import { SalvarFaccaoServicoDto } from './dto/faccao-servico.dto';
import { SERVICOS_FACCAO, ehFaccao, normalizarServico, servicoDef, validarPreco } from './faccao-servicos';

@Injectable()
export class FornecedoresService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(empresaId: number) {
    // Não carrega o catálogo (base64) na listagem — só um flag.
    const [fornecedores, comCat] = await Promise.all([
      this.prisma.fornecedor.findMany({ where: { empresaId }, orderBy: { id: 'asc' }, omit: { catalogo: true } }),
      this.prisma.fornecedor.findMany({ where: { empresaId, NOT: { catalogo: null } }, select: { id: true } }),
    ]);
    const catSet = new Set(comCat.map((f) => f.id));
    return fornecedores.map((f) => ({ ...f, temCatalogo: catSet.has(f.id) }));
  }

  /** Ficha do fornecedor: compras (OCs), notas de entrada e contas a pagar. */
  async resumo(id: number, empresaId: number, verPrecos = true) {
    const f = await this.findOne(id, empresaId);
    const servicos = await this.servicos(id, empresaId, verPrecos);
    const [ocs, notas, pagar, materiais, produtos] = await Promise.all([
      this.prisma.ordemCompra.findMany({ where: { fornecedorId: id }, select: { numero: true, valor: true, status: true, motivo: true }, orderBy: { id: 'desc' } }),
      this.prisma.notaEntrada.findMany({ where: { fornecedorId: id }, select: { id: true, numero: true, valor: true, emitidaEm: true }, orderBy: { id: 'desc' } }),
      this.prisma.contaPagar.findMany({ where: { empresaId, fornecedorId: id }, select: { id: true, categoria: true, referencia: true, valor: true, pago: true, vencimento: true, status: true }, orderBy: { vencimento: 'desc' } }),
      this.prisma.material.findMany({ where: { empresaId, fornecedorId: id }, select: { id: true, codigo: true, descricao: true, artigo: true, composicao: true, largura: true, gramatura: true, saldo: true, unidade: true }, orderBy: { descricao: 'asc' } }),
      // PRODUTOS DE REVENDA comprados deste fornecedor. O `codigoFornecedor` é o
      // artigo dele — é o que vai na OC para ele identificar o item.
      this.prisma.produto.findMany({
        where: { empresaId, fornecedorId: id },
        select: { id: true, codigo: true, descricao: true, cor: true, tipo: true, custo: true, precoBase: true, unidadeComercial: true, codigoFornecedor: true, descricaoFornecedor: true },
        orderBy: { descricao: 'asc' },
      }),
    ]);
    const soma = (arr: { valor: unknown }[]) => Number(arr.reduce((s, x) => s + Number(x.valor), 0).toFixed(2));
    const abertoPagar = Number(pagar.reduce((s, t) => s + (Number(t.valor) - Number(t.pago)), 0).toFixed(2));
    const limite = f.limiteCredito != null ? Number(f.limiteCredito) : null;
    return {
      fornecedor: { id: f.id, nome: f.nome, fantasia: f.nomeFantasia, cnpjCpf: f.cnpjCpf, temCatalogo: !!f.catalogo, catalogoNome: f.catalogoNome, limiteCredito: limite, condicaoPagamento: f.condicaoPagamento },
      credito: { limite, emAberto: abertoPagar, disponivel: limite != null ? Number((limite - abertoPagar).toFixed(2)) : null, condicaoPagamento: f.condicaoPagamento },
      // FACÇÃO vende serviço, não produto: a ficha troca "Produtos" por "Serviços".
      ehFaccao: ehFaccao(f),
      servicosCatalogo: SERVICOS_FACCAO.map((s) => ({ chave: s.chave, rotulo: s.rotulo })),
      servicos,
      precosVisiveis: verPrecos,
      compras: { qtd: ocs.length, valor: soma(ocs) },
      materiaisQtd: materiais.length,
      materiais: materiais.map((m) => ({ id: m.id, codigo: m.codigo, descricao: m.descricao, artigo: m.artigo, composicao: m.composicao, largura: m.largura != null ? Number(m.largura) : null, gramatura: m.gramatura != null ? Number(m.gramatura) : null, saldo: Number(m.saldo), unidade: m.unidade })),
      produtosQtd: produtos.length,
      produtos: produtos.map((p) => ({
        id: p.id, codigo: p.codigo, descricao: p.descricao, cor: p.cor, tipo: p.tipo,
        custo: p.custo != null ? Number(p.custo) : null,
        precoBase: p.precoBase != null ? Number(p.precoBase) : null,
        unidade: p.unidadeComercial ?? 'UN',
        codigoFornecedor: p.codigoFornecedor, descricaoFornecedor: p.descricaoFornecedor,
      })),
      notasEntrada: { qtd: notas.length, valor: soma(notas) },
      contasPagar: {
        qtd: pagar.length,
        total: soma(pagar),
        aberto: Number(pagar.reduce((s, t) => s + (Number(t.valor) - Number(t.pago)), 0).toFixed(2)),
      },
      listaCompras: ocs.map((o) => ({ numero: o.numero, valor: Number(o.valor), status: o.status, motivo: o.motivo })),
      listaNotas: notas.map((n) => ({ numero: n.numero, valor: Number(n.valor), emitidaEm: n.emitidaEm })),
      listaPagar: pagar.map((t) => ({ id: t.id, categoria: t.categoria, referencia: t.referencia, valor: Number(t.valor), saldo: Number(t.valor) - Number(t.pago), vencimento: t.vencimento, status: t.status })),
    };
  }

  // ---------- Serviços de facção (preço por produto × serviço) ----------

  /** Serviços que esta facção presta, com o produto de cada um. Sem `verPrecos`, o valor não sai da API. */
  async servicos(fornecedorId: number, empresaId: number, verPrecos = true) {
    const linhas = await this.prisma.faccaoServico.findMany({
      where: { empresaId, fornecedorId },
      include: { produto: { select: { id: true, codigo: true, descricao: true, cor: true, categoria: true, clienteGrupo: true, marca: true, custoFaccao: true } } },
      orderBy: [{ servico: 'asc' }, { produto: { codigo: 'asc' } }],
    });
    return linhas.map((l) => ({
      id: l.id,
      servico: l.servico,
      rotulo: servicoDef(l.servico)?.rotulo ?? l.servico,
      produtoId: l.produtoId,
      codigo: l.produto.codigo,
      descricao: l.produto.descricao,
      cor: l.produto.cor,
      categoria: l.produto.categoria,
      // De QUEM é a peça: é o que liga a facção ao cliente.
      cliente: l.produto.clienteGrupo || l.produto.marca || null,
      preco: verPrecos ? Number(l.preco) : null,
      custoFaccaoProduto: verPrecos && l.produto.custoFaccao != null ? Number(l.produto.custoFaccao) : null,
      obs: l.obs,
      atualizadoEm: l.atualizadoEm,
      atualizadoPor: l.atualizadoPor,
    }));
  }

  /** Cria ou atualiza o preço de UM serviço para UM produto nesta facção. */
  async salvarServico(fornecedorId: number, dto: SalvarFaccaoServicoDto, empresaId: number, usuario?: string | null) {
    await this.findOne(fornecedorId, empresaId);
    const servico = normalizarServico(dto.servico);
    if (!servico) throw new BadRequestException(`Serviço inválido. Use um destes: ${SERVICOS_FACCAO.map((s) => s.rotulo).join(', ')}.`);
    const v = validarPreco(dto.preco);
    if (v.erro || v.preco == null) throw new BadRequestException(v.erro);
    const produto = await this.prisma.produto.findUnique({ where: { id: dto.produtoId }, select: { id: true, empresaId: true, codigo: true } });
    if (!produto || produto.empresaId !== empresaId) throw new NotFoundException('Produto não encontrado. Selecione um produto já cadastrado.');
    const preco = new Prisma.Decimal(v.preco.toFixed(2));
    const obs = (dto.obs ?? '').trim() || null;
    const quem = usuario ?? null;
    const salvo = await this.prisma.faccaoServico.upsert({
      where: { fornecedorId_produtoId_servico: { fornecedorId, produtoId: produto.id, servico } },
      create: { empresaId, fornecedorId, produtoId: produto.id, servico, preco, obs, criadoPor: quem, atualizadoPor: quem },
      update: { preco, obs, atualizadoEm: new Date(), atualizadoPor: quem },
    });
    return { id: salvo.id, servico, produtoId: produto.id, codigo: produto.codigo, preco: Number(salvo.preco) };
  }

  async removerServico(fornecedorId: number, servicoId: number, empresaId: number) {
    const r = await this.prisma.faccaoServico.deleteMany({ where: { id: servicoId, fornecedorId, empresaId } });
    if (!r.count) throw new NotFoundException('Serviço não encontrado nesta facção.');
    return { removido: true, id: servicoId };
  }

  /** Baixa/visualiza o catálogo (PDF/imagem) do fornecedor. */
  async getCatalogo(id: number, empresaId: number) {
    const f = await this.prisma.fornecedor.findUnique({ where: { id }, select: { empresaId: true, catalogo: true, catalogoNome: true } });
    if (!f || f.empresaId !== empresaId) throw new NotFoundException(`Fornecedor ${id} não encontrado.`);
    if (!f.catalogo) throw new NotFoundException('Este fornecedor não tem catálogo anexado.');
    const m = /^data:([^;]+);base64,(.*)$/s.exec(f.catalogo);
    const contentType = m ? m[1] : 'application/octet-stream';
    const b64 = m ? m[2] : f.catalogo;
    const content = Buffer.from(b64, 'base64');
    const ext = contentType.includes('pdf') ? 'pdf' : /png/.test(contentType) ? 'png' : /jpe?g/.test(contentType) ? 'jpg' : 'bin';
    const filename = f.catalogoNome && /\.[a-z0-9]{2,4}$/i.test(f.catalogoNome) ? f.catalogoNome : `catalogo-${id}.${ext}`;
    return { content, contentType, filename };
  }

  async findOne(id: number, empresaId: number): Promise<Fornecedor> {
    const fornecedor = await this.prisma.fornecedor.findUnique({ where: { id } });
    if (!fornecedor || fornecedor.empresaId !== empresaId) {
      throw new NotFoundException(`Fornecedor ${id} não encontrado.`);
    }
    return fornecedor;
  }

  create(dto: CreateFornecedorDto, empresaId: number): Promise<Fornecedor> {
    return this.prisma.fornecedor.create({
      data: { empresaId, ...dto },
    });
  }

  async update(id: number, dto: UpdateFornecedorDto, empresaId: number): Promise<Fornecedor> {
    await this.findOne(id, empresaId);
    return this.prisma.fornecedor.update({ where: { id }, data: dto });
  }

  async remove(id: number, empresaId: number): Promise<{ removido: true; id: number }> {
    await this.findOne(id, empresaId);
    const [ocs, titulos] = await Promise.all([
      this.prisma.ordemCompra.count({ where: { fornecedorId: id } }),
      this.prisma.contaPagar.count({ where: { fornecedorId: id } }),
    ]);
    const b: string[] = [];
    if (ocs) b.push(`${ocs} ordem(ns) de compra`);
    if (titulos) b.push(`${titulos} título(s) a pagar`);
    if (b.length) throw new ConflictException(`Não é possível excluir: fornecedor vinculado a ${b.join(', ')}.`);
    await this.prisma.fornecedor.delete({ where: { id } });
    return { removido: true, id };
  }
}
