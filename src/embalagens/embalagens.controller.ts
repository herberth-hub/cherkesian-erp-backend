import { Body, Controller, Delete, Get, Param, ParseIntPipe, Post } from '@nestjs/common';
import { EmbalagensService } from './embalagens.service';
import { Areas } from '../common/decorators/acesso.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../auth/auth.types';

@Controller('embalagens')
export class EmbalagensController {
  constructor(private readonly service: EmbalagensService) {}

  @Get()
  findAll(@CurrentUser() user: AuthUser) {
    return this.service.findAll(user.empresaId);
  }

  @Post()
  salvar(@Body() dto: Record<string, unknown>, @CurrentUser() user: AuthUser) {
    return this.service.salvar(user.empresaId, dto as never);
  }

  @Get('peso/:pedidoId')
  peso(@Param('pedidoId', ParseIntPipe) pedidoId: number, @CurrentUser() user: AuthUser) {
    return this.service.pesoDoPedido(user.empresaId, pedidoId);
  }

  /** Peso, volumes e itens que vão na NF de uma EXPEDIÇÃO (popup de emissão). */
  @Get('peso-expedicao/:expedicaoId')
  pesoExpedicao(@Param('expedicaoId', ParseIntPipe) expedicaoId: number, @CurrentUser() user: AuthUser) {
    return this.service.pesoDaExpedicao(user.empresaId, expedicaoId);
  }

  /** POLÍTICA DE EXPEDIÇÃO: embalagens-padrão + produtos que ainda não a cumprem. */
  @Get('politica')
  politica(@CurrentUser() user: AuthUser) {
    return this.service.politica(user.empresaId);
  }

  /** Preenche em lote peso/embalagem dos produtos (só quem cuida do cadastro). */
  @Areas('cadastros')
  @Post('politica/aplicar')
  aplicarPolitica(@Body() dto: Record<string, unknown>, @CurrentUser() user: AuthUser) {
    return this.service.aplicarPolitica(user.empresaId, dto);
  }

  /** Plano de embalagem de itens ainda não salvos (formulário do orçamento/pedido). */
  @Post('plano')
  planoDeItens(@Body() dto: Record<string, unknown>, @CurrentUser() user: AuthUser) {
    return this.service.planoDeItens(user.empresaId, dto?.itens, dto?.preferencia);
  }

  /** Plano de embalagem + dados da cotação de frete de um pedido. */
  @Get('plano/:pedidoId')
  planoDoPedido(@Param('pedidoId', ParseIntPipe) pedidoId: number, @CurrentUser() user: AuthUser) {
    return this.service.planoDoPedido(user, pedidoId);
  }

  /** Escolhe em que o pedido vai embalado: caixa | fardo | (vazio = padrão do produto). */
  @Post('plano/:pedidoId/preferencia')
  preferencia(@Param('pedidoId', ParseIntPipe) pedidoId: number, @Body() dto: Record<string, unknown>, @CurrentUser() user: AuthUser) {
    return this.service.definirPreferencia(user, pedidoId, dto?.tipo);
  }

  @Delete(':id')
  remover(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.service.remover(user.empresaId, id);
  }
}
