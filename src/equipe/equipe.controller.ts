import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../auth/auth.types';
import { EquipeService } from './equipe.service';
import { ORDEM_PERSONAS, PersonaId } from './personas';
import { TgUpdate } from './telegram';

@Controller('equipe')
export class EquipeController {
  constructor(private readonly equipe: EquipeService) {}

  /** Webhook do Telegram (um por robô). Responde 200 na hora; o agente trabalha em segundo plano. */
  @Public()
  @Post('telegram/:persona')
  @HttpCode(HttpStatus.OK)
  webhook(@Param('persona') persona: string, @Headers('x-telegram-bot-api-secret-token') segredo: string, @Body() upd: TgUpdate) {
    if (!ORDEM_PERSONAS.includes(persona as PersonaId) || !this.equipe.segredoValido(persona, segredo)) {
      throw new ForbiddenException();
    }
    this.equipe.receber(persona as PersonaId, upd);
    return { ok: true };
  }

  @Get('status')
  status(@CurrentUser() user: AuthUser) {
    return this.equipe.status(user);
  }

  @Post('codigo')
  @HttpCode(HttpStatus.OK)
  codigo(@CurrentUser() user: AuthUser) {
    return this.equipe.gerarCodigo(user);
  }

  @Post('configurar')
  @HttpCode(HttpStatus.OK)
  configurar(@CurrentUser() user: AuthUser) {
    if (user.acesso !== 'total') throw new ForbiddenException('Só o administrador configura os robôs.');
    return this.equipe.configurarWebhooks();
  }

  /** Token do robô colado na tela (só o administrador). Token vazio remove. */
  @Post('robo')
  @HttpCode(HttpStatus.OK)
  robo(@CurrentUser() user: AuthUser, @Body() body: { persona?: string; token?: string }) {
    if (user.acesso !== 'total') throw new ForbiddenException('Só o administrador configura os robôs.');
    return this.equipe.salvarRobo(user, String(body?.persona ?? ''), String(body?.token ?? ''));
  }

  /** Chave de voz colada na tela (GROQ_API_KEY / GOOGLE_TTS_API_KEY). Vazia remove. */
  @Post('voz-chave')
  @HttpCode(HttpStatus.OK)
  vozChave(@CurrentUser() user: AuthUser, @Body() body: { nome?: string; valor?: string }) {
    if (user.acesso !== 'total') throw new ForbiddenException('Só o administrador configura a voz.');
    return this.equipe.salvarChaveVoz(user, String(body?.nome ?? ''), String(body?.valor ?? ''));
  }

  /** Aviso externo (ex.: Claude Code esperando aprovação): o Ricardo manda no seu privado. Só administrador. */
  @Post('aviso')
  @HttpCode(HttpStatus.OK)
  aviso(@CurrentUser() user: AuthUser, @Body() body: { texto?: string }) {
    if (user.acesso !== 'total') throw new ForbiddenException('Só o administrador envia avisos.');
    return this.equipe.avisarPrivado(user, String(body?.texto ?? ''));
  }

  @Get('tarefas')
  tarefas(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    return this.equipe.tarefas(user, status);
  }
}
