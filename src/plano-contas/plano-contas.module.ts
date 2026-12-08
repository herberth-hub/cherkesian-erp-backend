import { Module } from '@nestjs/common';
import { PlanoContasController } from './plano-contas.controller';
import { PlanoContasService } from './plano-contas.service';

@Module({
  controllers: [PlanoContasController],
  providers: [PlanoContasService],
})
export class PlanoContasModule {}
