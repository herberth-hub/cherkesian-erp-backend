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

@Module({
  imports: [AgenteModule, ExpedicoesModule, WhatsappModule, NfeModule, EmbalagensModule],
  controllers: [EquipeController],
  providers: [EquipeService, FiscalEquipeService, AuditoriaEquipeService],
})
export class EquipeModule {}
