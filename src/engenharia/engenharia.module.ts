import { Module } from '@nestjs/common';
import { EngenhariaController } from './engenharia.controller';
import { EngenhariaService } from './engenharia.service';
import { MockupIaService } from './mockup-ia.service';

@Module({ controllers: [EngenhariaController], providers: [EngenhariaService, MockupIaService], exports: [EngenhariaService, MockupIaService] })
export class EngenhariaModule {}
