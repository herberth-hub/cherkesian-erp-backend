import { Controller, Get, Query } from '@nestjs/common';
import { DashboardService } from './dashboard.service';
import { Areas } from '../common/decorators/acesso.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { AuthUser } from '../auth/auth.types';

@Areas('dashboard')
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  /**
   * KPIs do topo. Também liberado pela área `tv`: o Painel de TV (mural do chão de
   * fábrica) consome este endpoint, e perfis como `chao` não têm `dashboard`.
   * O próprio serviço já esconde faturamento/curva ABC conforme o perfil.
   */
  @Areas('dashboard', 'tv')
  @Get()
  kpis(@CurrentUser() user: AuthUser) {
    return this.dashboardService.kpis(user.empresaId, user.acesso, user);
  }

  /**
   * Painel do Diretor: índices (0–100) por pilar da empresa.
   *
   * Área `diretoria`, NÃO `dashboard`: o pilar Faturamento traz faturado no mês,
   * mês anterior, a receber em aberto e inadimplência em reais, e o de Pedidos
   * traz ticket médio e pipeline. O menu já não oferecia esta tela ao comercial,
   * à produção e à expedição — mas o endpoint aceitava qualquer um com
   * `dashboard`, que é quase todo mundo. Quem soubesse a URL via tudo.
   */
  @Areas('diretoria')
  @Get('indices')
  indices(@CurrentUser() user: AuthUser) {
    return this.dashboardService.indices(user.empresaId);
  }

  /**
   * Painel do Vendedor: o mesmo acompanhamento do diretor, só que da CARTEIRA.
   *
   * Área `vendas` (não `diretoria`): os números são da carteira de quem pede —
   * o perfil `vendedor` é travado na própria carteira pelo serviço, e `?rep=` só
   * vale para quem não é vendedor (o dono abrindo o painel da equipe).
   */
  @Areas('vendas')
  @Get('vendedor')
  painelVendedor(@CurrentUser() user: AuthUser, @Query('rep') rep?: string) {
    return this.dashboardService.painelVendedor(user, rep);
  }

  /** Representantes com carteira — alimenta o seletor do Painel do Vendedor. */
  @Areas('vendas')
  @Get('vendedor/representantes')
  representantesDoPainel(@CurrentUser() user: AuthUser) {
    return this.dashboardService.representantesDoPainel(user);
  }

  /** Mapa mental de causa raiz de um pilar (drill-down até o registro).
   *  Mesma área do painel: o drill de Faturamento desce até o título em aberto. */
  @Areas('diretoria')
  @Get('drill')
  drill(@CurrentUser() user: AuthUser, @Query('pilar') pilar: string) {
    return this.dashboardService.drill(user.empresaId, pilar || '');
  }
}
