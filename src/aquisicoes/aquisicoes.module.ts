import { Module } from '@nestjs/common';
import { AquisicoesController } from './aquisicoes.controller';
import { AquisicoesService } from './aquisicoes.service';

@Module({
  controllers: [AquisicoesController],
  providers: [AquisicoesService],
})
export class AquisicoesModule {}
