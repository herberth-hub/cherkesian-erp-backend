import { Module } from '@nestjs/common';
import { AgenteModule } from '../agente/agente.module';
import { ExpedicoesModule } from '../expedicoes/expedicoes.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { NfeModule } from '../nfe/nfe.module';
import { EmbalagensModule } from '../embalagens/embalagens.module';
import { FiscalEquipeService } from './fiscal.service';
import { AuditoriaEquipeService } from './auditoria.service';
import { EquipeController } from './equipe.controller';
import { EquipeService } from './equipe.service';
import { EmailEquipeService } from './email/email-equipe.service';
import { DocumentosModule } from '../documentos/documentos.module';
import { FinanceiroModule } from '../financeiro/financeiro.module';
import { EngenhariaModule } from '../engenharia/engenharia.module';
import { NotasEntradaModule } from '../notas-entrada/notas-entrada.module';
import { NfEntradaEquipeService } from './nf-entrada.service';
import { MercadoLivreModule } from '../mercadolivre/mercadolivre.module';
import { MlVendedorService } from '../mercadolivre/ml-vendedor.service';

@Module({
  imports: [AgenteModule, ExpedicoesModule, WhatsappModule, NfeModule, EmbalagensModule, DocumentosModule, FinanceiroModule, EngenhariaModule, NotasEntradaModule, MercadoLivreModule],
  controllers: [EquipeController],
  providers: [EquipeService, FiscalEquipeService, AuditoriaEquipeService, EmailEquipeService, NfEntradaEquipeService, MlVendedorService],
})
export class EquipeModule {}
