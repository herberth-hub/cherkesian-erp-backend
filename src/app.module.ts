import { join } from 'path';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ServeStaticModule } from '@nestjs/serve-static';
import { BancosModule } from './bancos/bancos.module';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { ArquivosModule } from './arquivos/arquivos.module';
import { AuthModule } from './auth/auth.module';
import { UsuariosModule } from './usuarios/usuarios.module';
import { ClientesModule } from './clientes/clientes.module';
import { FornecedoresModule } from './fornecedores/fornecedores.module';
import { ProdutosModule } from './produtos/produtos.module';
import { MateriaisModule } from './materiais/materiais.module';
import { ConsumoModule } from './consumo/consumo.module';
import { PedidosModule } from './pedidos/pedidos.module';
import { PilotosModule } from './pilotos/pilotos.module';
import { ComprasModule } from './compras/compras.module';
import { OpsModule } from './ops/ops.module';
import { RastreioModule } from './rastreio/rastreio.module';
import { PortalModule } from './portal/portal.module';
import { AnomaliasModule } from './anomalias/anomalias.module';
import { KitsModule } from './kits/kits.module';
import { BiModule } from './bi/bi.module';
import { EstoqueModule } from './estoque/estoque.module';
import { GaveteiroModule } from './gaveteiro/gaveteiro.module';
import { ExpedicoesModule } from './expedicoes/expedicoes.module';
import { FinanceiroModule } from './financeiro/financeiro.module';
import { MedidasModule } from './medidas/medidas.module';
import { DocumentosModule } from './documentos/documentos.module';
import { EmailModule } from './email/email.module';
import { NfeModule } from './nfe/nfe.module';
import { NotasEntradaModule } from './notas-entrada/notas-entrada.module';
import { CreditoModule } from './credito/credito.module';
import { EmpresaModule } from './empresa/empresa.module';
import { SgqModule } from './sgq/sgq.module';
import { EngenhariaModule } from './engenharia/engenharia.module';
import { NotificacoesModule } from './notificacoes/notificacoes.module';
import { FiliaisModule } from './filiais/filiais.module';
import { AgenteModule } from './agente/agente.module';
import { EquipeModule } from './equipe/equipe.module';
import { RelatoriosModule } from './relatorios/relatorios.module';
import { LogsModule } from './logs/logs.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { PcpModule } from './pcp/pcp.module';
import { LookupModule } from './lookup/lookup.module';
import { MercadoLivreModule } from './mercadolivre/mercadolivre.module';
import { TrayModule } from './tray/tray.module';
import { WhatsappModule } from './whatsapp/whatsapp.module';
import { EmbalagensModule } from './embalagens/embalagens.module';
import { TransportadorasModule } from './transportadoras/transportadoras.module';
import { RetalhosModule } from './retalhos/retalhos.module';
import { CobrancaModule } from './cobranca/cobranca.module';
import { ContratosModule } from './contratos/contratos.module';
import { CrmModule } from './crm/crm.module';
import { RhModule } from './rh/rh.module';
import { PosVendaModule } from './posvenda/posvenda.module';
import { PlanoContasModule } from './plano-contas/plano-contas.module';
import { AquisicoesModule } from './aquisicoes/aquisicoes.module';
import { AppController } from './app.controller';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { RolesGuard } from './common/guards/roles.guard';
import { BusinessHoursGuard } from './common/guards/business-hours.guard';
import { AuditInterceptor } from './common/interceptors/audit.interceptor';

@Module({
  imports: [
    // envFilePath fixo torna o .env independente do diretório de execução;
    // em produção (Render) não há arquivo .env e usa-se process.env normalmente.
    ConfigModule.forRoot({ isGlobal: true, envFilePath: join(__dirname, '..', '.env') }),
    // Rate limiting (anti brute-force / abuso): 200 req / 60s por IP (padrão global).
    // Rotas sensíveis (login) apertam esse limite via @Throttle no controller.
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 200 }]),
    // Serve o frontend (public/) na raiz; a API fica sob /api/v1.
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, '..', 'public'),
      exclude: ['/api/(.*)'],
      serveStaticOptions: {
        // index.html/sw.js sempre da rede (nunca versão velha em cache do navegador);
        // demais estáticos podem cachear normalmente.
        setHeaders: (res, path) => {
          if (/\.(html)$/i.test(path) || /sw\.js$/i.test(path)) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      },
    }),
    PrismaModule,
    ArquivosModule,
    AuthModule,
    UsuariosModule,
    ClientesModule,
    FornecedoresModule,
    ProdutosModule,
    MateriaisModule,
    ConsumoModule,
    PedidosModule,
    BancosModule,
    PilotosModule,
    ComprasModule,
    OpsModule,
    RastreioModule,
    PortalModule,
    AnomaliasModule,
    KitsModule,
    BiModule,
    EstoqueModule,
    GaveteiroModule,
    ExpedicoesModule,
    FinanceiroModule,
    MedidasModule,
    EmailModule,
    DocumentosModule,
    NfeModule,
    NotasEntradaModule,
    CreditoModule,
    EmpresaModule,
    SgqModule,
    EngenhariaModule,
    NotificacoesModule,
    FiliaisModule,
    AgenteModule,
    EquipeModule,
    RelatoriosModule,
    LogsModule,
    DashboardModule,
    PcpModule,
    LookupModule,
    MercadoLivreModule,
    TrayModule,
    WhatsappModule,
    EmbalagensModule,
    TransportadorasModule,
    RetalhosModule,
    CobrancaModule,
    ContratosModule,
    CrmModule,
    RhModule,
    PosVendaModule,
    PlanoContasModule,
    AquisicoesModule,
  ],
  controllers: [AppController],
  providers: [
    // Rate limit ANTES de tudo (barra brute-force/abuso mesmo em rota pública).
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // Ordem importa: autentica -> checa RBAC -> checa horário comercial.
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: BusinessHoursGuard },
    // Auditoria global de toda escrita.
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule {}
