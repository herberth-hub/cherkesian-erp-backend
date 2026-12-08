import { Injectable, NotFoundException } from '@nestjs/common';
import { Medida } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateMedidaDto } from './dto/create-medida.dto';
import { UpdateMedidaDto } from './dto/update-medida.dto';
import { AuthUser } from '../auth/auth.types';
import { clienteEhDaCarteira, escopoCarteira } from '../common/rbac/carteira';

/**
 * Ficha de medidas dos colaboradores do cliente.
 *
 * `user` presente => vale a CARTEIRA do vendedor: ele lista, cria, edita e apaga
 * só ficha de cliente dele. Antes a tela trazia as fichas (nome e medidas de
 * funcionários) de todos os clientes da empresa. Produção e comercial seguem
 * vendo tudo — `escopoCarteira` só limita o perfil `vendedor`.
 */
@Injectable()
export class MedidasService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(empresaId: number, clienteId?: number, user?: AuthUser): Promise<Medida[]> {
    const esc = user ? await escopoCarteira(this.prisma, user) : { limitado: false, clienteIds: [] as number[] };
    // Com `?clienteId=` fora da carteira o resultado é vazio, não erro: é filtro de lista.
    const daCarteira = esc.limitado ? { clienteId: { in: clienteId ? esc.clienteIds.filter((c) => c === clienteId) : esc.clienteIds } } : {};
    return this.prisma.medida.findMany({
      where: { empresaId, ...(clienteId ? { clienteId } : {}), ...daCarteira },
      include: { cliente: { select: { id: true, nome: true } } },
      orderBy: [{ clienteId: 'asc' }, { colaborador: 'asc' }],
    });
  }

  async findOne(id: number, empresaId: number, user?: AuthUser): Promise<Medida> {
    const medida = await this.prisma.medida.findUnique({ where: { id } });
    if (!medida || medida.empresaId !== empresaId) {
      throw new NotFoundException(`Ficha de medida ${id} não encontrada.`);
    }
    // Fora da carteira: o mesmo "não encontrada", para não revelar que existe.
    if (user && !(await clienteEhDaCarteira(this.prisma, user, medida.clienteId))) {
      throw new NotFoundException(`Ficha de medida ${id} não encontrada.`);
    }
    return medida;
  }

  async create(dto: CreateMedidaDto, empresaId: number, user?: AuthUser): Promise<Medida> {
    const cliente = await this.prisma.cliente.findUnique({ where: { id: dto.clienteId } });
    if (!cliente || cliente.empresaId !== empresaId) {
      throw new NotFoundException(`Cliente ${dto.clienteId} não encontrado.`);
    }
    if (user && !(await clienteEhDaCarteira(this.prisma, user, dto.clienteId))) {
      throw new NotFoundException(`Cliente ${dto.clienteId} não encontrado.`);
    }
    return this.prisma.medida.create({ data: { empresaId, ...dto } });
  }

  async update(id: number, dto: UpdateMedidaDto, empresaId: number, user?: AuthUser): Promise<Medida> {
    await this.findOne(id, empresaId, user); // o DTO de edição não troca o cliente da ficha
    return this.prisma.medida.update({ where: { id }, data: dto });
  }

  async remove(id: number, empresaId: number, user?: AuthUser): Promise<{ removido: number }> {
    await this.findOne(id, empresaId, user);
    await this.prisma.medida.delete({ where: { id } });
    return { removido: id };
  }
}
