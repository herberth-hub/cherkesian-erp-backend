import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { PlanoContasService } from './plano-contas.service';
import { Areas } from '../common/decorators/acesso.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../auth/auth.types';

class CriarContaDto {
  @IsString() @Matches(/^[1-9](\.\d{1,3}){1,3}$/, { message: 'Código inválido. Ex.: 6.2.13' }) codigo!: string;
  @IsString() @MinLength(3) @MaxLength(120) nome!: string;
  @IsOptional() @IsBoolean() sintetica?: boolean;
  @IsOptional() @IsString() @MaxLength(500) observacao?: string;
}

class EditarContaDto {
  @IsOptional() @IsString() @MinLength(3) @MaxLength(120) nome?: string;
  @IsOptional() @IsString() @MaxLength(500) observacao?: string;
  @IsOptional() @IsBoolean() ativa?: boolean;
}

class VincularDto {
  @IsString() @MinLength(1) @MaxLength(120) categoria!: string;
  @IsString() @Matches(/^[1-9](\.\d{1,3}){1,3}$/) contaCodigo!: string;
}

class ConfirmarDto {
  @IsOptional() @IsArray() @ArrayMaxSize(300) @IsString({ each: true }) chaves?: string[];
}

class DesvincularDto {
  @IsString() @MinLength(1) @MaxLength(120) categoria!: string;
}

/**
 * Plano de contas gerencial + leitura por conta (DRE).
 *
 * Área `pagar`: a tela mostra o contas a pagar inteiro agrupado por conta —
 * folha, impostos, empréstimos. Fica com quem já enxerga o a pagar (dono,
 * financeiro e contabilidade); a trava por login do dono vem junto pelo guard.
 */
@Areas('pagar')
@Controller('plano-contas')
export class PlanoContasController {
  constructor(private readonly service: PlanoContasService) {}

  @Get()
  painel(@CurrentUser() user: AuthUser) {
    return this.service.painel(user.empresaId);
  }

  @Get('leitura')
  leitura(
    @CurrentUser() user: AuthUser,
    @Query('de') de: string,
    @Query('ate') ate: string,
    @Query('filialId') filialId?: string,
    @Query('base') base?: string,
  ) {
    const fid = Number(filialId);
    return this.service.leitura(user.empresaId, {
      de: String(de || ''),
      ate: String(ate || ''),
      filialId: Number.isInteger(fid) && fid > 0 ? fid : null,
      base: base === 'caixa' ? 'caixa' : 'competencia',
    });
  }

  @Post('contas')
  criarConta(@Body() dto: CriarContaDto, @CurrentUser() user: AuthUser) {
    return this.service.criarConta(user.empresaId, dto, user.usuario);
  }

  @Patch('contas/:id')
  editarConta(@Param('id', ParseIntPipe) id: number, @Body() dto: EditarContaDto, @CurrentUser() user: AuthUser) {
    return this.service.editarConta(user.empresaId, id, dto, user.usuario);
  }

  @Delete('contas/:id')
  excluirConta(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.excluirConta(user.empresaId, id);
  }

  @Post('categorias/vincular')
  @HttpCode(HttpStatus.OK)
  vincular(@Body() dto: VincularDto, @CurrentUser() user: AuthUser) {
    return this.service.vincular(user.empresaId, dto, user.usuario);
  }

  @Post('categorias/confirmar')
  @HttpCode(HttpStatus.OK)
  confirmar(@Body() dto: ConfirmarDto, @CurrentUser() user: AuthUser) {
    return this.service.confirmar(user.empresaId, dto.chaves, user.usuario);
  }

  @Post('categorias/desvincular')
  @HttpCode(HttpStatus.OK)
  desvincular(@Body() dto: DesvincularDto, @CurrentUser() user: AuthUser) {
    return this.service.desvincular(user.empresaId, dto.categoria);
  }
}
