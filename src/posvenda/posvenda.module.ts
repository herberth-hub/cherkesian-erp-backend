import { Module } from '@nestjs/common';
import { PesquisaPublicaController, PosVendaController } from './posvenda.controller';
import { PosVendaService } from './posvenda.service';

@Module({
  controllers: [PosVendaController, PesquisaPublicaController],
  providers: [PosVendaService],
})
export class PosVendaModule {}
