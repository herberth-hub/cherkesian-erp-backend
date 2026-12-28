import { Controller, Get, Param, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { RastreioService } from './rastreio.service';

/**
 * Página que o QR da etiqueta de lote abre. Pública: quem lê é o cliente com a
 * peça na mão, sem login. Quem autoriza é a assinatura do link (rastreio.util).
 */
@Controller('rastreio')
export class RastreioController {
  constructor(private readonly rastreio: RastreioService) {}

  @Public()
  @Get(':op/:tam/:sig')
  async pagina(@Param('op') op: string, @Param('tam') tam: string, @Param('sig') sig: string, @Res() res: Response) {
    const r = await this.rastreio.pagina(op, tam, sig);
    res.status(r.status);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.send(r.html);
  }
}
