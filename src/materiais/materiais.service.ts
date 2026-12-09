import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Material, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateMaterialDto } from './dto/create-material.dto';
import { UpdateMaterialDto } from './dto/update-material.dto';
import { proximoCodigo } from '../common/utils/codigo.util';
import { normalizarConservacao, validarConservacao } from './conservacao';

@Injectable()
export class MateriaisService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Por padrão devolve só os ATIVOS: esta lista é o que as telas oferecem para
   * escolher (ficha técnica, nota de entrada, ordem de compra), e cadastro morto
   * aparecendo lá é como alguém escolhe o material errado.
   *
   * `incluirInativos` é para as telas de CADASTRO (Matéria-prima e Aviamentos),
   * que precisam mostrar o inativo — com selo — para dar para reativar.
   */
  findAll(empresaId: number, incluirInativos = false): Promise<Material[]> {
    return this.prisma.material.findMany({
      where: { empresaId, ...(incluirInativos ? {} : { ativo: true }) },
      orderBy: { codigo: 'asc' },
    });
  }

  async findOne(id: number, empresaId: number): Promise<Material> {
    const material = await this.prisma.material.findUnique({ where: { id } });
    if (!material || material.empresaId !== empresaId) {
      throw new NotFoundException(`Material ${id} não encontrado.`);
    }
    return material;
  }

  async create(dto: CreateMaterialDto, empresaId: number): Promise<Material> {
    const codigo =
      dto.codigo?.trim() ||
      (await this.gerarCodigo(dto.categoria, empresaId, dto.prefixo ?? 'MP'));
    try {
      return await this.prisma.material.create({
        data: {
          empresaId,
          codigo,
          categoria: dto.categoria,
          // A família é o artigo genérico sem cor ("BRIM MISTO"), e é por ela que
          // a ficha técnica acha o material. Ela estava no DTO mas não era gravada
          // nem aqui nem no update: quem preenchia na tela via o campo voltar vazio.
          familia: dto.familia,
          descricao: dto.descricao,
          cor: dto.cor,
          unidade: dto.unidade ?? 'un',
          saldo: dto.saldo ?? 0,
          minimo: dto.minimo ?? 0,
          custo: dto.custo ?? 0,
          localizacao: dto.localizacao,
          fornecedorId: dto.fornecedorId,
          artigo: dto.artigo,
          codigoArtigo: dto.codigoArtigo,
          composicao: dto.composicao,
          largura: dto.largura,
          gramatura: dto.gramatura,
          gramaturaLinear: dto.gramaturaLinear,
          pecasPorKg: dto.pecasPorKg,
          conservacao: this.conservacaoDoDto(dto.conservacao),
          ativo: dto.ativo ?? true,
        },
      });
    } catch (err) {
      throw this.tratarErroUnico(err, codigo);
    }
  }

  async update(id: number, dto: UpdateMaterialDto, empresaId: number): Promise<Material> {
    await this.findOne(id, empresaId);
    return this.prisma.material.update({
      where: { id },
      data: {
        categoria: dto.categoria,
        familia: dto.familia,
        descricao: dto.descricao,
        cor: dto.cor,
        unidade: dto.unidade,
        saldo: dto.saldo,
        minimo: dto.minimo,
        custo: dto.custo,
        localizacao: dto.localizacao,
        fornecedorId: dto.fornecedorId,
        artigo: dto.artigo,
        codigoArtigo: dto.codigoArtigo,
        composicao: dto.composicao,
        largura: dto.largura,
        gramatura: dto.gramatura,
        gramaturaLinear: dto.gramaturaLinear,
        pecasPorKg: dto.pecasPorKg,
        conservacao: this.conservacaoDoDto(dto.conservacao),
        ativo: dto.ativo,
      },
    });
  }

  /**
   * Campo ausente não mexe (undefined); vazio limpa (null); preenchido só entra se
   * cada código existir no vocabulário — símbolo de lavagem errado na etiqueta da
   * peça estraga a roupa do cliente, então não se grava texto livre aqui.
   */
  private conservacaoDoDto(v: string | undefined): string | null | undefined {
    if (v === undefined) return undefined;
    const erro = validarConservacao(v);
    if (erro) throw new BadRequestException(erro);
    return normalizarConservacao(v);
  }

  async remove(id: number, empresaId: number): Promise<{ removido: true; id: number }> {
    await this.findOne(id, empresaId);
    const bom = await this.prisma.consumo.count({ where: { materialId: id } });
    if (bom) throw new ConflictException(`Não é possível excluir: material usado em ${bom} ficha(s) técnica(s) (BOM).`);
    await this.prisma.material.delete({ where: { id } });
    return { removido: true, id };
  }

  /**
   * Materiais com saldo abaixo do mínimo — apoio a compras/estoque.
   * Inativo fica de fora: ninguém deve ser cobrado a repor o que saiu de linha.
   */
  async abaixoDoMinimo(empresaId: number): Promise<Material[]> {
    const materiais = await this.prisma.material.findMany({ where: { empresaId, ativo: true } });
    return materiais.filter((m) => m.saldo.lessThan(m.minimo));
  }

  private async gerarCodigo(
    categoria: string,
    empresaId: number,
    prefixo: 'MP' | 'AVI' = 'MP',
  ): Promise<string> {
    const existentes = await this.prisma.material.findMany({
      where: { empresaId },
      select: { codigo: true },
    });
    return proximoCodigo(prefixo, categoria, existentes.map((m) => m.codigo));
  }

  private tratarErroUnico(err: unknown, codigo: string): Error {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return new ConflictException(`Já existe um material com o código "${codigo}".`);
    }
    return err as Error;
  }
}
