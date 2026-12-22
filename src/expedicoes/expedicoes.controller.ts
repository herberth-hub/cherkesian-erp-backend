import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Post, Put, Req } from '@nestjs/common';
import { Request } from 'express';
import { ExpedicoesService } from './expedicoes.service';
import { CreateExpedicaoDto } from './dto/create-expedicao.dto';
import { CreateExpedicaoAvulsaDto, MOTIVOS_AVULSA } from './dto/create-expedicao-avulsa.dto';
import { Areas } from '../common/decorators/acesso.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../auth/auth.types';
import { negarAoVendedor } from '../common/rbac/carteira';

@Areas('expedicao')
@Controller('expedicoes')
export class ExpedicoesController {
  constructor(private readonly expedicoesService: ExpedicoesService) {}

  @Get()
  findAll(@CurrentUser() user: AuthUser) {
    return this.expedicoesService.findAll(user.empresaId);
  }

  /**
   * Ordens de expedição ABERTAS (enviadas ao setor e ainda não despachadas) —
   * o Painel da Expedição. Sem valores: só o que se confere e embala.
   */
  @Get('ordens')
  ordens(@CurrentUser() user: AuthUser) {
    return this.expedicoesService.ordens(user.empresaId);
  }

  /** Arquiva a foto do canhoto assinado da NF. */
  @Post(':id/canhoto')
  @HttpCode(HttpStatus.OK)
  salvarCanhoto(@Param('id', ParseIntPipe) id: number, @Body('img') img: string, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.salvarCanhoto(id, user.empresaId, img);
  }

  /** Retorna a foto do canhoto arquivado. */
  @Get(':id/canhoto')
  getCanhoto(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.getCanhoto(id, user.empresaId);
  }

  @Post()
  create(@Body() dto: CreateExpedicaoDto, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.create(dto, user.empresaId);
  }

  /**
   * Gera a expedição direto do pedido (sem OP) — revenda/faturamento.
   *
   * A área `vendas` continua aqui porque o COMERCIAL expede pelo botão do pedido.
   * O perfil `vendedor` tem a mesma área e NÃO expede (decisão de 08/12/2026):
   * gerar expedição reserva estoque e move o pedido de etapa. Como a área não
   * separa os dois perfis, a trava é explícita.
   */
  @Areas('vendas', 'expedicao')
  @Post('do-pedido/:pedidoId')
  @HttpCode(HttpStatus.CREATED)
  criarDoPedido(
    @Param('pedidoId', ParseIntPipe) pedidoId: number,
    @Body() body: { senhaLiberacao?: string } | undefined,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    negarAoVendedor(user, 'gerar expedição');
    // Item de PRODUÇÃO sem OP só expede com a senha de liberação (desde 22/12/2026).
    return this.expedicoesService.criarDoPedido(pedidoId, user.empresaId, { usuario: user.usuario, senha: body?.senhaLiberacao, ip: req.ip });
  }

  @Areas('vendas', 'expedicao')
  @Post('parcial/:pedidoId')
  @HttpCode(HttpStatus.CREATED)
  criarParcial(
    @Param('pedidoId', ParseIntPipe) pedidoId: number,
    @Body() dto: { itens: Array<{ pedidoItemId: number; quantidade?: number; grade?: Record<string, number> }>; senhaLiberacao?: string },
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    negarAoVendedor(user, 'gerar expedição');
    return this.expedicoesService.criarParcial(pedidoId, dto, user.empresaId, { usuario: user.usuario, senha: dto?.senhaLiberacao, ip: req.ip });
  }

  /** A senha de liberação (expedir item de produção sem OP) já foi cadastrada? */
  @Get('senha-liberacao')
  senhaLiberacao(@CurrentUser() user: AuthUser) {
    return this.expedicoesService.senhaLiberacaoStatus(user.empresaId);
  }

  /** ADMIN: cadastra/troca a senha de liberação. O banco guarda só o hash. */
  @Put('senha-liberacao')
  definirSenhaLiberacao(@Body('senha') senha: string, @CurrentUser() user: AuthUser) {
    if (user.acesso !== 'total') throw new ForbiddenException('Só o administrador cadastra a senha de liberação.');
    return this.expedicoesService.definirSenhaLiberacao(user.empresaId, senha, user.usuario);
  }

  /**
   * Peças que a PRODUÇÃO acabou de etiquetar com destino "Expedição": vira a
   * ordem no Painel da Expedição na hora, só com essas peças (decisão do
   * Herberth, 15/12/2026). Por isso a área da produção também chama.
   */
  @Areas('pcp', 'producao', 'expedicao')
  @Post('da-op/:opId')
  @HttpCode(HttpStatus.CREATED)
  criarDaOp(
    @Param('opId', ParseIntPipe) opId: number,
    @Body() dto: { grade?: Record<string, unknown> },
    @CurrentUser() user: AuthUser,
  ) {
    return this.expedicoesService.criarDaOp(opId, dto?.grade ?? {}, user.empresaId);
  }

  /** Etiqueta de expedição (QR + código de barras) preenchida do pedido. */
  @Get(':id/etiqueta')
  etiqueta(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.etiqueta(id, user.empresaId);
  }

  /** Etiquetas unitárias (1 por peça) para bipagem 1-a-1 na conferência. */
  @Get(':id/etiquetas-unitarias')
  etiquetasUnitarias(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.etiquetasUnitarias(id, user.empresaId, user.usuario);
  }

  // ===== Plano de embalagem por caixa =====
  @Post(':id/caixas')
  @HttpCode(HttpStatus.OK)
  salvarCaixas(@Param('id', ParseIntPipe) id: number, @Body() body: { caixas?: unknown[]; permitirExcesso?: boolean }, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.salvarCaixas(id, user.empresaId, (body?.caixas ?? []) as never, !!body?.permitirExcesso);
  }

  @Get(':id/caixas/etiquetas')
  etiquetasCaixas(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.etiquetasCaixas(id, user.empresaId);
  }

  // ===== Dupla conferência + despacho =====
  @Get(':id/conferencia')
  conferencia(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.conferencia(id, user.empresaId);
  }

  @Post(':id/conferir')
  @HttpCode(HttpStatus.OK)
  conferir(@Param('id', ParseIntPipe) id: number, @Body('codigo') codigo: string, @Body('caixa') caixa: number, @Body('tipo') tipo: string, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.conferir(id, user.empresaId, codigo, user.usuario, caixa, tipo);
  }

  /** ADMIN: ajusta a expedição ao que foi conferido (p/ faturar só o conferido). */
  @Post(':id/ajustar-conferido')
  @HttpCode(HttpStatus.OK)
  ajustarAoConferido(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    if (user.acesso !== 'total') throw new ForbiddenException('Apenas o administrador pode faturar só o conferido.');
    return this.expedicoesService.ajustarAoConferido(id, user.empresaId);
  }

  /** ADMIN: itens do pedido p/ dizer o que leva uma expedição SEM retrato (formulário manual). */
  @Get(':id/itens-a-definir')
  itensADefinir(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    if (user.acesso !== 'total') throw new ForbiddenException('Apenas o administrador pode definir os itens da expedição.');
    return this.expedicoesService.itensADefinir(id, user.empresaId);
  }

  /** ADMIN: grava o que a expedição leva (retrato) e abate o expedido do pedido. */
  @Post(':id/definir-itens')
  @HttpCode(HttpStatus.OK)
  definirItens(
    @Param('id', ParseIntPipe) id: number,
    @Body('itens') itens: Array<{ pedidoItemId: number; grade?: Record<string, number>; quantidade?: number }>,
    @CurrentUser() user: AuthUser,
  ) {
    if (user.acesso !== 'total') throw new ForbiddenException('Apenas o administrador pode definir os itens da expedição.');
    return this.expedicoesService.definirItens(id, user.empresaId, user.usuario, itens ?? []);
  }

  /** Itens da expedição em formato editável (admin) — quantidade por tamanho + máximo. */
  @Get(':id/itens-editaveis')
  itensEditaveis(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    if (user.acesso !== 'total') throw new ForbiddenException('Apenas o administrador pode editar as quantidades da expedição.');
    return this.expedicoesService.itensEditaveis(id, user.empresaId);
  }

  /** ADMIN: edita as quantidades desta expedição (incluir a mais / tirar). */
  @Post(':id/editar-itens')
  @HttpCode(HttpStatus.OK)
  editarItens(
    @Param('id', ParseIntPipe) id: number,
    @Body('itens') itens: Array<{ pedidoItemId: number; grade?: Record<string, number>; quantidade?: number }>,
    @CurrentUser() user: AuthUser,
  ) {
    if (user.acesso !== 'total') throw new ForbiddenException('Apenas o administrador pode editar as quantidades da expedição.');
    return this.expedicoesService.editarItens(id, user.empresaId, itens ?? []);
  }

  /** Troca o tipo de um volume já separado (caixa ↔ fardo) na conferência. */
  @Post(':id/volume-tipo')
  @HttpCode(HttpStatus.OK)
  definirTipoVolume(@Param('id', ParseIntPipe) id: number, @Body('caixa') caixa: number, @Body('tipo') tipo: string, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.definirTipoVolume(id, user.empresaId, Math.floor(Number(caixa) || 0), tipo);
  }

  /** Devolve UMA peça/kit já conferido (tira da caixa) para rebipar na caixa certa. */
  @Post(':id/devolver-peca')
  @HttpCode(HttpStatus.OK)
  devolverPeca(@Param('id', ParseIntPipe) id: number, @Body('codigo') codigo: string, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.devolverPeca(id, user.empresaId, codigo, user.usuario);
  }

  @Post(':id/zerar-conferencia')
  @HttpCode(HttpStatus.OK)
  zerarConferencia(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    if (user.acesso !== 'total') {
      throw new ForbiddenException('Apenas o administrador da conta pode zerar a conferência.');
    }
    return this.expedicoesService.zerarConferencia(id, user.empresaId);
  }

  /** Zera UMA caixa específica (devolve só as peças dela ao estoque). */
  @Post(':id/zerar-caixa')
  @HttpCode(HttpStatus.OK)
  zerarCaixa(@Param('id', ParseIntPipe) id: number, @Body('caixa') caixa: number, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.zerarCaixa(id, user.empresaId, Math.floor(Number(caixa) || 0));
  }

  @Post(':id/despachar')
  @HttpCode(HttpStatus.OK)
  despachar(
    @Param('id', ParseIntPipe) id: number,
    @Body('codigoMaster') codigoMaster: string,
    @Body('forcar') forcar: boolean,
    @Body('transportadora') transportadora: string,
    @Body('rastreio') rastreio: string,
    @CurrentUser() user: AuthUser,
  ) {
    // Baixa direta (sem conferir peça a peça) só para o administrador da conta.
    const forcarAdmin = !!forcar && user.acesso === 'total';
    return this.expedicoesService.despachar(id, user.empresaId, user.usuario, codigoMaster, forcarAdmin, transportadora, rastreio);
  }

  /**
   * Código de rastreio DO TRANSPORTADOR. Pode ser informado depois do despacho —
   * é o que costuma acontecer. Mandar vazio limpa (corrige digitação errada).
   */
  @Post(':id/rastreio')
  @HttpCode(HttpStatus.OK)
  definirRastreio(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { rastreio?: string; transportadora?: string },
    @CurrentUser() user: AuthUser,
  ) {
    return this.expedicoesService.definirRastreio(id, user.empresaId, user.usuario, body?.rastreio, body?.transportadora);
  }

  /** Canais de envio homologados — a expedição escolhe um na hora do despacho. */
  @Get('canais-envio')
  canaisEnvio() {
    return this.expedicoesService.canaisEnvio();
  }

  /** Motivos válidos de uma saída sem pedido e sem NF. */
  @Get('motivos-avulsa')
  motivosAvulsa() {
    return MOTIVOS_AVULSA;
  }

  /** Expedição AVULSA: saída sem pedido de venda e sem nota fiscal. */
  @Post('avulsa')
  @HttpCode(HttpStatus.CREATED)
  criarAvulsa(@Body() dto: CreateExpedicaoAvulsaDto, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.criarAvulsa(dto, user.empresaId, user.usuario);
  }

  /** Admin: conclui a conferência sem bipar (marca "conferida", NÃO despacha). */
  @Post(':id/conferir-direto')
  @HttpCode(HttpStatus.OK)
  conferirDireto(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    if (user.acesso !== 'total') throw new ForbiddenException('Somente o administrador pode concluir a conferência sem bipar.');
    return this.expedicoesService.conferirSemBip(id, user.empresaId);
  }

  /**
   * Lança a conta a receber de uma expedição que foi despachada SEM NF.
   * É ato financeiro: exige a área de contas a receber, não só expedição.
   */
  @Areas('receber')
  @Post(':id/cobranca')
  @HttpCode(HttpStatus.CREATED)
  lancarCobranca(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: { vencimento?: string; formaPagamento?: string; valor?: number; parcelas?: number; cobrar?: 'boleto' | 'transferencia' },
    @CurrentUser() user: AuthUser,
  ) {
    if (dto?.cobrar && dto.cobrar !== 'boleto' && dto.cobrar !== 'transferencia') {
      throw new BadRequestException('Forma de cobrança inválida: use boleto ou transferencia.');
    }
    return this.expedicoesService.lancarCobranca(id, user.empresaId, user.usuario, dto ?? {});
  }

  /** Estorna a expedição (volta a operação pro pedido de venda p/ reexpedir/parcial). */
  @Post(':id/estornar')
  @HttpCode(HttpStatus.OK)
  estornar(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser) {
    return this.expedicoesService.estornar(id, user.empresaId);
  }
}
