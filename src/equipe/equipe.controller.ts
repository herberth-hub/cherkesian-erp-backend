import { Body, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../auth/auth.types';
import { EquipeService } from './equipe.service';
import { ORDEM_PERSONAS, PersonaId } from './personas';
import { TgUpdate } from './telegram';
import { EmailEquipeService } from './email/email-equipe.service';

const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

@Controller('equipe')
export class EquipeController {
  constructor(private readonly equipe: EquipeService, private readonly email: EmailEquipeService) {}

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

  /** API Id / API Secret do Vectorizer.AI (Eduardo vetoriza logos). Vazio remove. */
  @Post('vetor-chave')
  @HttpCode(HttpStatus.OK)
  vetorChave(@CurrentUser() user: AuthUser, @Body() body: { nome?: string; valor?: string }) {
    if (user.acesso !== 'total') throw new ForbiddenException('Só o administrador configura o Vectorizer.AI.');
    return this.equipe.salvarChaveVetor(user, String(body?.nome ?? ''), String(body?.valor ?? ''));
  }

  /** Aviso externo (ex.: Claude Code esperando aprovação): o Ricardo manda no seu privado. Só administrador. */
  @Post('aviso')
  @HttpCode(HttpStatus.OK)
  aviso(@CurrentUser() user: AuthUser, @Body() body: { texto?: string }) {
    if (user.acesso !== 'total') throw new ForbiddenException('Só o administrador envia avisos.');
    return this.equipe.avisarPrivado(user, String(body?.texto ?? ''));
  }

  // ===== E-mail da equipe (Gmail só leitura) — tudo só administrador =====

  private soAdmin(user: AuthUser) {
    if (user.acesso !== 'total') throw new ForbiddenException('Só o administrador configura o e-mail da equipe.');
  }

  @Get('email')
  emailListar(@CurrentUser() user: AuthUser) {
    this.soAdmin(user);
    return this.email.listar(user);
  }

  /** ID / chave secreta do cliente OAuth do Google colados na tela. Vazio remove. */
  @Post('email/credencial')
  @HttpCode(HttpStatus.OK)
  emailCredencial(@CurrentUser() user: AuthUser, @Body() body: { nome?: string; valor?: string }) {
    this.soAdmin(user);
    return this.email.salvarCredencial(user, String(body?.nome ?? ''), String(body?.valor ?? ''));
  }

  /** Link do Google (vale 10 min, uso único) para conectar uma caixa à Júlia ou à Bia. */
  @Post('email/conectar')
  @HttpCode(HttpStatus.OK)
  emailConectar(@CurrentUser() user: AuthUser, @Body() body: { persona?: string; filtro?: string }) {
    this.soAdmin(user);
    return this.email.conectar(user, String(body?.persona ?? ''), String(body?.filtro ?? ''));
  }

  @Post('email/:id/desconectar')
  @HttpCode(HttpStatus.OK)
  emailDesconectar(@CurrentUser() user: AuthUser, @Param('id', ParseIntPipe) id: number) {
    this.soAdmin(user);
    return this.email.desconectar(user, id);
  }

  /** Volta do Google depois da autorização. Pública: quem prova é o state assinado. */
  @Public()
  @Get('email/retorno')
  @Header('content-type', 'text/html; charset=utf-8')
  @Header('cache-control', 'no-store')
  async emailRetorno(@Query('code') code?: string, @Query('state') state?: string, @Query('error') error?: string) {
    const r = await this.email.retorno(String(code ?? ''), String(state ?? ''), error);
    return `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(r.titulo)}</title>
<body style="font-family:system-ui,sans-serif;max-width:520px;margin:60px auto;padding:0 18px;color:#222"><h2 style="color:${r.ok ? '#2e7d4f' : '#b3412f'}">${r.ok ? '✅' : '⚠️'} ${escHtml(r.titulo)}</h2><p style="font-size:16px;line-height:1.5">${escHtml(r.texto)}</p></body></html>`;
  }

  @Get('tarefas')
  tarefas(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    return this.equipe.tarefas(user, status);
  }
}
