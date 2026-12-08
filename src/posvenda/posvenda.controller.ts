import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsArray, IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Request } from 'express';
import { PosVendaService } from './posvenda.service';
import { Areas } from '../common/decorators/acesso.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../auth/auth.types';

class ConfigDto {
  @IsOptional() @IsBoolean() automatico?: boolean;
  @IsOptional() @IsInt() @Min(0) @Max(60) diasAposSaida?: number;
  @IsOptional() @IsInt() @Min(0) @Max(365) intervaloDias?: number;
  @IsOptional() @IsString() @Matches(/^\d{2}:\d{2}$/, { message: 'horario deve ser HH:MM.' }) horario?: string;
  @IsOptional() @IsString() @MaxLength(200) copiaPara?: string;
}

class EnviarDto {
  @IsArray() @IsInt({ each: true }) ids!: number[];
}

class TratarDto {
  @IsString() @MinLength(5) @MaxLength(2000) tratativa!: string;
}

/** Tela Pós-venda (comercial). Admin sempre. */
@Areas('vendas', 'clientes')
@Controller('pos-venda')
export class PosVendaController {
  constructor(private readonly service: PosVendaService) {}

  /** Identifica as entregas novas e devolve indicadores + fila + respostas. */
  @Get()
  painel(@CurrentUser() user: AuthUser) {
    return this.service.painel(user.empresaId);
  }

  @Post('config')
  @HttpCode(HttpStatus.OK)
  saveConfig(@Body() dto: ConfigDto, @CurrentUser() user: AuthUser) {
    return this.service.saveConfig(user.empresaId, dto);
  }

  /** Texto exato do convite que o cliente recebe. */
  @Get(':id/previa')
  previa(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.previa(user.empresaId, id);
  }

  /** Envia (ou reenvia) o convite das pesquisas escolhidas. */
  @Post('enviar')
  @HttpCode(HttpStatus.OK)
  enviar(@Body() dto: EnviarDto, @CurrentUser() user: AuthUser) {
    return this.service.enviar(user.empresaId, dto.ids);
  }

  /** O cliente avisou que recebeu: abre a pesquisa sem esperar canhoto/prazo. */
  @Post('entregue/:expedicaoId')
  @HttpCode(HttpStatus.OK)
  marcarEntregue(@Param('expedicaoId', ParseIntPipe) expedicaoId: number, @CurrentUser() user: AuthUser) {
    return this.service.marcarEntregue(user.empresaId, expedicaoId, user.usuario);
  }

  /** Registra o retorno dado ao cliente após a avaliação. */
  @Post(':id/tratar')
  @HttpCode(HttpStatus.OK)
  tratar(@Param('id', ParseIntPipe) id: number, @Body() dto: TratarDto, @CurrentUser() user: AuthUser) {
    return this.service.tratar(user.empresaId, id, dto.tratativa, user.usuario);
  }
}

/**
 * Página pública da pesquisa (public/pesquisa.html) — sem login: quem tem o
 * link (token aleatório de 24 caracteres) responde. Limite de chamadas apertado
 * para ninguém varrer tokens.
 */
@Public()
@Throttle({ default: { limit: 20, ttl: 60000 } })
@Controller('pesquisa')
export class PesquisaPublicaController {
  constructor(private readonly service: PosVendaService) {}

  @Get(':token')
  ver(@Param('token') token: string) {
    return this.service.publico(token);
  }

  @Post(':token')
  @HttpCode(HttpStatus.OK)
  responder(@Param('token') token: string, @Body() body: Record<string, unknown>, @Req() req: Request) {
    const xff = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    return this.service.responder(token, body, xff || req.ip || null);
  }
}
