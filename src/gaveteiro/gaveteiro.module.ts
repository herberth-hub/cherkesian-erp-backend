import { Module } from '@nestjs/common';
import { GaveteiroController } from './gaveteiro.controller';
import { GaveteiroService } from './gaveteiro.service';

@Module({
  controllers: [GaveteiroController],
  providers: [GaveteiroService],
})
export class GaveteiroModule {}
