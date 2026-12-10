import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post } from '@nestjs/common';
import { ExpedicoesService } from './expedicoes.service';
import { Areas } from '../common/decorators/acesso.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../auth/auth.types';

/**
 * Entregas do motorista da casa. Área própria (`entregas`) porque o perfil
 * `motorista` NÃO tem a área `expedicao`: ele não lista, não confere e não
 * despacha — só vê o que saiu com ele e sobe a foto do canhoto.
 */
@Areas('entregas')
@Controller('entregas')
export class EntregasController {
  constructor(private readonly expedicoesService: ExpedicoesService) {}

  /** O que saiu com o motorista: sem canhoto primeiro, depois as últimas entregues. */
  @Get()
  listar(@CurrentUser() user: AuthUser) {
    return this.expedicoesService.entregasDoMotorista(user.empresaId);
  }

  /** Foto do canhoto assinado, tirada na entrega. */
  @Post(':id/canhoto')
  @HttpCode(HttpStatus.OK)
  enviarCanhoto(@Param('id', ParseIntPipe) id: number, @Body('img') img: string, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.canhotoDoMotorista(id, user.empresaId, img);
  }

  /** A foto que ele mandou — para conferir se ficou legível. */
  @Get(':id/canhoto')
  verCanhoto(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.verCanhotoDoMotorista(id, user.empresaId);
  }
}
