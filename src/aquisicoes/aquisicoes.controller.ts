import { Body, Controller, Delete, ForbiddenException, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { Areas } from '../common/decorators/acesso.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../auth/auth.types';
import { AquisicoesService, DadosAquisicao } from './aquisicoes.service';

/**
 * Login que enxerga o planejamento de aquisições. Decisão do Herberth
 * (29/12/2026): "só eu, adm". Nem o perfil total dos outros, nem o financeiro,
 * nem a contabilidade. Precisa casar com AQUISICOES_LOGINS_UI do index.html.
 */
export const AQUISICOES_LOGINS = ['admin'];

export function podeVerAquisicoes(user: Pick<AuthUser, 'usuario'> | null | undefined): boolean {
  const u = String(user?.usuario ?? '').trim().toLowerCase();
  return AQUISICOES_LOGINS.includes(u);
}

/** Área `usuarios` (só o perfil total) + a trava por login acima. */
@Areas('usuarios')
@Controller('aquisicoes')
export class AquisicoesController {
  constructor(private readonly svc: AquisicoesService) {}

  private exigirDono(user: AuthUser) {
    if (!podeVerAquisicoes(user)) throw new ForbiddenException('O planejamento de aquisições é restrito ao administrador.');
  }

  @Get()
  listar(@Query('ano') ano: string | undefined, @CurrentUser() user: AuthUser) {
    this.exigirDono(user);
    const a = Number(ano) || new Date().getFullYear() + 1;
    return this.svc.listar(user.empresaId, a);
  }

  /** Faturamento real por mês + estatística — base da visão de capacidade. */
  @Get('capacidade')
  capacidade(@CurrentUser() user: AuthUser) {
    this.exigirDono(user);
    return this.svc.capacidade(user.empresaId);
  }

  @Post()
  criar(@Body() dto: DadosAquisicao, @CurrentUser() user: AuthUser) {
    this.exigirDono(user);
    return this.svc.criar(user.empresaId, dto ?? {});
  }

  @Patch(':id')
  editar(@Param('id', ParseIntPipe) id: number, @Body() dto: DadosAquisicao, @CurrentUser() user: AuthUser) {
    this.exigirDono(user);
    return this.svc.editar(id, user.empresaId, dto ?? {});
  }

  @Delete(':id')
  excluir(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    this.exigirDono(user);
    return this.svc.excluir(id, user.empresaId);
  }
}
