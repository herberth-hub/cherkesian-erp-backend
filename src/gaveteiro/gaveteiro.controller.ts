import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Req } from '@nestjs/common';
import { Request } from 'express';
import { GaveteiroService } from './gaveteiro.service';
import {
  AtualizarArmarioDto,
  AtualizarGavetaDto,
  CriarArmarioDto,
  CriarRetiradaDto,
  EventoDispositivoDto,
  ReimprimirRetiradaDto,
  SimularLeituraDto,
  ValidarDispositivoDto,
} from './dto/gaveteiro.dto';
import { Areas } from '../common/decorators/acesso.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../auth/auth.types';

function ipDe(req: Request): string | undefined {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) return fwd.split(',')[0].trim();
  return req.ip ?? undefined;
}

/** Gaveteiro com trava — aba dentro do Estoque. */
@Areas('estoque')
@Controller('gaveteiro')
export class GaveteiroController {
  constructor(private readonly svc: GaveteiroService) {}

  @Get()
  painel(@CurrentUser() user: AuthUser) {
    return this.svc.painel(user.empresaId);
  }

  @Post('armarios')
  @HttpCode(HttpStatus.CREATED)
  criarArmario(@Body() dto: CriarArmarioDto, @CurrentUser() user: AuthUser) {
    return this.svc.criarArmario(user.empresaId, dto);
  }

  @Patch('armarios/:id')
  atualizarArmario(@Param('id', ParseIntPipe) id: number, @Body() dto: AtualizarArmarioDto, @CurrentUser() user: AuthUser) {
    return this.svc.atualizarArmario(id, user.empresaId, dto);
  }

  /** ADMIN: gera/troca a chave que vai gravada na placa. Aparece uma vez só. */
  @Post('armarios/:id/chave')
  gerarChave(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.svc.gerarChave(id, user);
  }

  /** Bipa/cola o código no ERP, sem o armário (teste ou abertura de emergência). */
  @Post('armarios/:id/simular')
  @HttpCode(HttpStatus.OK)
  simular(@Param('id', ParseIntPipe) id: number, @Body() dto: SimularLeituraDto, @CurrentUser() user: AuthUser) {
    return this.svc.simular(id, user.empresaId, dto.codigo, user.usuario);
  }

  @Patch('gavetas/:id')
  atualizarGaveta(@Param('id', ParseIntPipe) id: number, @Body() dto: AtualizarGavetaDto, @CurrentUser() user: AuthUser) {
    return this.svc.atualizarGaveta(id, user.empresaId, dto);
  }

  @Post('retiradas')
  @HttpCode(HttpStatus.CREATED)
  criarRetirada(@Body() dto: CriarRetiradaDto, @CurrentUser() user: AuthUser) {
    return this.svc.criarRetirada(user.empresaId, user.usuario, dto);
  }

  @Post('retiradas/:id/reimprimir')
  @HttpCode(HttpStatus.OK)
  reimprimir(@Param('id', ParseIntPipe) id: number, @Body() dto: ReimprimirRetiradaDto, @CurrentUser() user: AuthUser) {
    return this.svc.reimprimir(id, user.empresaId, dto?.horas);
  }

  @Post('retiradas/:id/cancelar')
  @HttpCode(HttpStatus.OK)
  cancelar(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.svc.cancelar(id, user.empresaId, user.usuario);
  }

  // ===== chamadas da PLACA do armário: sem login, autenticadas pela chave do armário =====

  /** A placa bipou um romaneio. Responde `{ abrir, segundos }` ou `{ recusado }`. */
  @Public()
  @Post('dispositivo/validar')
  @HttpCode(HttpStatus.OK)
  validar(@Headers('x-armario-chave') chave: string | undefined, @Body() dto: ValidarDispositivoDto, @Req() req: Request) {
    return this.svc.validarDispositivo(chave, dto.codigo, ipDe(req));
  }

  /** Sensor de gaveta (fechada / aberta demais) ou sinal de vida. */
  @Public()
  @Post('dispositivo/evento')
  @HttpCode(HttpStatus.OK)
  evento(@Headers('x-armario-chave') chave: string | undefined, @Body() dto: EventoDispositivoDto, @Req() req: Request) {
    return this.svc.eventoDispositivo(chave, dto, ipDe(req));
  }
}
