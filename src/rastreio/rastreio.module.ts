import { Module } from '@nestjs/common';
import { OpsModule } from '../ops/ops.module';
import { RastreioController } from './rastreio.controller';
import { RastreioService } from './rastreio.service';

@Module({
  imports: [OpsModule],
  controllers: [RastreioController],
  providers: [RastreioService],
})
export class RastreioModule {}
