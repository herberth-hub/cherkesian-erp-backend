import { Body, Controller, Delete, ForbiddenException, Get, Param, ParseIntPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { RhService } from './rh.service';
import { ComprovanteDto, CreateFuncionarioDto, FeriasDto, FeriasPeriodoDto, PontoBatchDto, PontoItemDto, RecessoDto, UpdateFuncionarioDto } from './dto/rh.dto';
import { Areas } from '../common/decorators/acesso.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../auth/auth.types';
import { ehLoginDoDono } from '../common/rbac/acesso.config';

/** Salário, VT, VR e adiantamento: só o dono (admin/agente). */
const verDinheiro = (u: AuthUser) => ehLoginDoDono(u.usuario);

/** Holerite e comprovante de pagamento mostram o salário: mesma regra do dinheiro. */
const exigirDono = (u: AuthUser) => {
  if (!verDinheiro(u)) throw new ForbiddenException('Valores e comprovantes de pagamento são restritos ao administrador.');
};

// RH: admin (total) + financeiro + contabilidade (para baixar a folha).
@Areas('rh')
@Controller('rh')
export class RhController {
  constructor(private readonly rh: RhService) {}

  // ---- Funcionários ----
  @Get('funcionarios')
  listar(@CurrentUser() user: AuthUser) {
    return this.rh.listar(user.empresaId, verDinheiro(user));
  }

  @Get('funcionarios/:id')
  obter(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.rh.obterVisivel(id, user.empresaId, verDinheiro(user));
  }

  @Post('funcionarios')
  criar(@Body() dto: CreateFuncionarioDto, @CurrentUser() user: AuthUser) {
    return this.rh.criar(dto, user.empresaId, verDinheiro(user));
  }

  @Patch('funcionarios/:id')
  atualizar(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateFuncionarioDto, @CurrentUser() user: AuthUser) {
    return this.rh.atualizar(id, dto, user.empresaId, verDinheiro(user));
  }

  @Delete('funcionarios/:id')
  remover(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.rh.remover(id, user.empresaId);
  }

  // ---- VT e VR do mês (valor por dia × dias trabalhados) ----
  @Get('vales')
  vales(@Query('mes') mes: string, @CurrentUser() user: AuthUser) {
    exigirDono(user);
    return this.rh.valesDoMes(user.empresaId, mes);
  }

  // ---- Controle de férias (aquisitivo, limite do concessivo, aviso de vencimento) ----
  @Get('ferias-controle')
  feriasControle(@CurrentUser() user: AuthUser) {
    return this.rh.feriasControle(user.empresaId);
  }

  @Post('ferias-periodos')
  salvarFeriasPeriodo(@Body() dto: FeriasPeriodoDto, @CurrentUser() user: AuthUser) {
    return this.rh.salvarFeriasPeriodo(dto, user.empresaId, user.usuario);
  }

  @Delete('ferias-periodos/:id')
  removerFeriasPeriodo(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.rh.removerFeriasPeriodo(id, user.empresaId);
  }

  // ---- Dias sem expediente da empresa (férias coletivas, recesso) ----
  @Get('recessos')
  recessos(@CurrentUser() user: AuthUser) {
    return this.rh.listarRecessos(user.empresaId);
  }

  @Post('recessos')
  criarRecesso(@Body() dto: RecessoDto, @CurrentUser() user: AuthUser) {
    return this.rh.criarRecesso(dto, user.empresaId);
  }

  @Delete('recessos/:id')
  removerRecesso(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.rh.removerRecesso(id, user.empresaId);
  }

  // ---- Comprovantes de pagamento (holerite, vale, VT, VR, 13º, férias) ----
  @Get('funcionarios/:id/comprovantes')
  comprovantes(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    exigirDono(user);
    return this.rh.listarComprovantes(id, user.empresaId);
  }

  @Post('funcionarios/:id/comprovantes')
  anexarComprovante(@Param('id', ParseIntPipe) id: number, @Body() dto: ComprovanteDto, @CurrentUser() user: AuthUser) {
    exigirDono(user);
    return this.rh.anexarComprovante(id, dto, user.empresaId, user.usuario);
  }

  @Get('comprovantes/:id/arquivo')
  async arquivoComprovante(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser, @Res() res: Response) {
    exigirDono(user);
    const a = await this.rh.arquivoComprovante(id, user.empresaId);
    res.set({ 'Content-Type': a.contentType, 'Content-Disposition': `inline; filename="${a.filename}"`, 'Cache-Control': 'private, no-store' });
    res.send(a.content);
  }

  @Delete('comprovantes/:id')
  removerComprovante(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    exigirDono(user);
    return this.rh.removerComprovante(id, user.empresaId);
  }

  // ---- Ponto ----
  @Get('funcionarios/:id/pontos')
  pontos(@Param('id', ParseIntPipe) id: number, @Query('mes') mes: string, @CurrentUser() user: AuthUser) {
    return this.rh.pontosDoMes(id, user.empresaId, mes);
  }

  @Post('pontos')
  salvarPonto(@Body() dto: PontoItemDto, @CurrentUser() user: AuthUser) {
    return this.rh.salvarPonto(dto, user.empresaId);
  }

  @Post('pontos/importar')
  importar(@Body() dto: PontoBatchDto, @CurrentUser() user: AuthUser) {
    return this.rh.importarPontos(dto, user.empresaId);
  }

  @Delete('pontos/:id')
  removerPonto(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.rh.removerPonto(id, user.empresaId);
  }

  // ---- Resumo mensal (folha p/ contabilidade) ----
  @Get('resumo')
  resumo(@Query('mes') mes: string, @CurrentUser() user: AuthUser) {
    return this.rh.resumoMes(user.empresaId, mes, verDinheiro(user));
  }

  // ---- Férias / afastamentos ----
  @Get('ferias')
  listarFerias(@Query('funcionarioId') funcionarioId: string, @CurrentUser() user: AuthUser) {
    return this.rh.listarFerias(user.empresaId, funcionarioId ? Number(funcionarioId) : undefined);
  }

  @Post('ferias')
  criarFerias(@Body() dto: FeriasDto, @CurrentUser() user: AuthUser) {
    return this.rh.criarFerias(dto, user.empresaId);
  }

  @Delete('ferias/:id')
  removerFerias(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.rh.removerFerias(id, user.empresaId);
  }
}
