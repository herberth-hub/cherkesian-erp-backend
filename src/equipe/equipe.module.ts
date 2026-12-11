import { Module } from '@nestjs/common';
import { AgenteModule } from '../agente/agente.module';
import { ExpedicoesModule } from '../expedicoes/expedicoes.module';
import { EquipeController } from './equipe.controller';
import { EquipeService } from './equipe.service';

@Module({
  imports: [AgenteModule, ExpedicoesModule],
  controllers: [EquipeController],
  providers: [EquipeService],
})
export class EquipeModule {}
