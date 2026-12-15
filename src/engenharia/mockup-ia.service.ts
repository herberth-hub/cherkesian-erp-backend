import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { chaveOuEnv } from '../common/utils/chaves-salvas';
import { ArquivosService } from '../arquivos/arquivos.service';

/**
 * Mockup com IA (OpenAI / ChatGPT Images).
 *
 * A ficha do produto (descrição, cor, tecido, aplicações, observações de
 * confecção) vira o texto do pedido; o mockup atual da cor, a foto do modelo e
 * as imagens que o usuário subir (logo em PNG, foto da peça do cliente) vão
 * como referência visual. A imagem volta para a tela e SÓ é gravada no produto
 * quando o usuário aprova — cada geração custa, e a primeira nem sempre serve.
 *
 * Configuração (Render → Environment):
 *   OPENAI_API_KEY        chave da API da OpenAI (platform.openai.com) — obrigatória
 *   OPENAI_IMAGE_MODEL    padrão gpt-image-2 (o gpt-image-1 foi desligado em out/2026)
 *   OPENAI_IMAGE_QUALITY  low | medium | high — padrão medium
 *   OPENAI_IMAGE_SIZE     padrão 1024x1536 (retrato, como os mockups da ficha)
 */
type Vista = 'frente' | 'costas';
export type MockupIaDto = {
  produtoId: number;
  corId?: number | null;
  vista?: Vista;
  instrucoes?: string;
  usarMockupAtual?: boolean;
  usarFotoModelo?: boolean;
  referencias?: string[]; // data URIs (png/jpeg/webp)
};
type Imagem = { tipo: string; bytes: Buffer; nome: string };

const TIPOS_OK = ['image/png', 'image/jpeg', 'image/webp'];
const MAX_REFS = 6;
const MAX_BYTES_REF = 8 * 1024 * 1024;
/** Freio de custo: gerações por usuário por hora (memória do processo). */
const LIMITE_HORA = 30;

@Injectable()
export class MockupIaService {
  private readonly log = new Logger(MockupIaService.name);
  private readonly usos = new Map<number, number[]>();

  constructor(private readonly prisma: PrismaService, private readonly arquivos: ArquivosService) {}

  /** Chave colada na tela Equipe virtual vale mais que a do Render. */
  private get chave() { return chaveOuEnv('OPENAI_API_KEY'); }
  private get modelo() { return (process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2').trim(); }
  private get qualidade() { return (process.env.OPENAI_IMAGE_QUALITY || 'medium').trim(); }
  private get tamanho() { return (process.env.OPENAI_IMAGE_SIZE || '1024x1536').trim(); }

  status() {
    return { configurado: !!this.chave, modelo: this.modelo, qualidade: this.qualidade, tamanho: this.tamanho, limitePorHora: LIMITE_HORA };
  }

  /** Texto do pedido à IA, montado só com o que está na ficha — nada inventado. */
  static montarPrompt(p: {
    descricao: string; categoria?: string | null; grupo?: string | null; cor?: string | null; tecido?: string | null;
    composicao?: string | null; aplicacoes?: unknown; especificacoes?: string | null; marca?: string | null;
  }, vista: Vista, instrucoes: string, temReferencia: boolean): string {
    const linhas: string[] = [];
    linhas.push('Photorealistic e-commerce product mockup of a professional work uniform garment, for a B2B uniform catalog.');
    linhas.push(`Garment (Portuguese name): ${p.descricao}${p.grupo || p.categoria ? ` — type: ${p.grupo || p.categoria}` : ''}.`);
    if (p.cor) linhas.push(`Color(s) (Portuguese): ${p.cor}. Reproduce these colors faithfully.`);
    if (p.tecido || p.composicao) linhas.push(`Fabric: ${[p.tecido, p.composicao].filter(Boolean).join(' — ')}. Render a realistic texture of this fabric.`);
    const apps = Array.isArray(p.aplicacoes) ? (p.aplicacoes as Array<Record<string, unknown>>) : [];
    const appsTxt = apps
      .map((a) => [a?.tipo, a?.tamanho, a?.local].filter((x) => x != null && String(x).trim()).join(' '))
      .filter(Boolean);
    if (appsTxt.length) linhas.push(`Decorations (embroidery / print), with size and position: ${appsTxt.join('; ')}.`);
    if (p.especificacoes) linhas.push(`Construction notes from the tech pack (Portuguese): ${String(p.especificacoes).replace(/\s+/g, ' ').slice(0, 700)}`);
    linhas.push(
      vista === 'costas'
        ? 'Show the BACK view of the garment.'
        : 'Show the FRONT view of the garment.',
    );
    linhas.push('Ghost-mannequin / invisible-mannequin style, garment centered and fully visible, on a plain light gray seamless studio background, soft even lighting, sharp details on seams, collar, cuffs, pockets and closures. No person, no hanger, no props, no watermark, no added text.');
    if (temReferencia) {
      linhas.push('Use the attached reference images as the source of truth: keep the same cut, panels, color blocking, trims, logo artwork and logo placement shown in them. Logos must be reproduced exactly, not redrawn or invented.');
    } else {
      linhas.push('Do not invent logos or brand names that are not described above.');
    }
    if (instrucoes) linhas.push(`Additional instructions from the product engineer (Portuguese, follow them): ${instrucoes}`);
    return linhas.join('\n');
  }

  private conferirLimite(usuarioId: number) {
    const agora = Date.now();
    const lista = (this.usos.get(usuarioId) || []).filter((t) => agora - t < 3600_000);
    if (lista.length >= LIMITE_HORA) {
      throw new BadRequestException(`Limite de ${LIMITE_HORA} mockups por hora atingido. Tente de novo mais tarde.`);
    }
    lista.push(agora);
    this.usos.set(usuarioId, lista);
  }

  private static deDataUri(v: string, nome: string): Imagem | null {
    const p = ArquivosService.partesDoDataUri(String(v || ''));
    if (!p) return null;
    const tipo = p.tipo.toLowerCase() === 'image/jpg' ? 'image/jpeg' : p.tipo.toLowerCase();
    if (!TIPOS_OK.includes(tipo)) return null;
    if (p.bytes.length > MAX_BYTES_REF) throw new BadRequestException(`Imagem de referência "${nome}" passa de 8 MB.`);
    return { tipo, bytes: p.bytes, nome };
  }

  private async doArquivo(valor: string | null | undefined, nome: string): Promise<Imagem | null> {
    if (!valor) return null;
    try {
      const a = await this.arquivos.bytes(valor);
      if (!a) return null;
      const tipo = a.tipo.toLowerCase() === 'image/jpg' ? 'image/jpeg' : a.tipo.toLowerCase();
      return TIPOS_OK.includes(tipo) ? { tipo, bytes: a.bytes, nome } : null;
    } catch {
      return null; // anexo sumido do bucket: segue sem ele
    }
  }

  async gerar(empresaId: number, usuarioId: number, dto: MockupIaDto) {
    if (!this.chave) {
      throw new ServiceUnavailableException('Mockup com IA ainda não configurado: falta a chave da OpenAI — o administrador cola em Equipe virtual › Voz da equipe.');
    }
    const vista: Vista = dto.vista === 'costas' ? 'costas' : 'frente';
    const produto = await this.prisma.produto.findFirst({
      where: { id: Number(dto.produtoId), empresaId },
      select: {
        id: true, codigo: true, descricao: true, categoria: true, grupo: true, cor: true, tecido: true, composicao: true,
        aplicacoes: true, especificacoes: true, marca: true, fotoModelo: true,
      },
    });
    if (!produto) throw new NotFoundException('Produto não encontrado.');
    let cor: { id: number; nome: string; mockupFrente: string | null; mockupCostas: string | null } | null = null;
    if (dto.corId) {
      cor = await this.prisma.produtoCor.findFirst({
        where: { id: Number(dto.corId), produtoId: produto.id },
        select: { id: true, nome: true, mockupFrente: true, mockupCostas: true },
      });
      if (!cor) throw new NotFoundException('Cor não pertence a este produto.');
    }

    const refs: Imagem[] = [];
    if (dto.usarMockupAtual !== false && cor) {
      // A vista pedida primeiro; a outra ajuda a IA a manter o mesmo modelo.
      const principal = vista === 'frente' ? cor.mockupFrente : cor.mockupCostas;
      const outra = vista === 'frente' ? cor.mockupCostas : cor.mockupFrente;
      const a = await this.doArquivo(principal, `mockup-${vista}`); if (a) refs.push(a);
      const b = await this.doArquivo(outra, `mockup-${vista === 'frente' ? 'costas' : 'frente'}`); if (b) refs.push(b);
    }
    if (dto.usarFotoModelo) {
      const f = await this.doArquivo(produto.fotoModelo, 'foto-modelo'); if (f) refs.push(f);
    }
    (dto.referencias || []).forEach((r, i) => {
      const img = MockupIaService.deDataUri(r, `referencia-${i + 1}`);
      if (!img) throw new BadRequestException(`Referência ${i + 1}: use imagem PNG, JPG ou WEBP (logo vetorizado .ai/.pdf não serve — exporte em PNG).`);
      refs.push(img);
    });
    if (refs.length > MAX_REFS) refs.splice(MAX_REFS);

    const instrucoes = String(dto.instrucoes || '').trim().slice(0, 1500);
    const prompt = MockupIaService.montarPrompt(
      { ...produto, cor: cor?.nome || produto.cor },
      vista, instrucoes, refs.length > 0,
    );

    this.conferirLimite(usuarioId);
    const t0 = Date.now();
    const b64 = refs.length ? await this.chamarEdicao(prompt, refs) : await this.chamarGeracao(prompt);
    this.log.log(`mockup IA: produto ${produto.codigo} cor ${cor?.nome ?? '-'} ${vista} · ${refs.length} ref · ${this.modelo}/${this.qualidade} · ${Math.round((Date.now() - t0) / 1000)}s · usuário ${usuarioId}`);
    return {
      imagem: `data:image/png;base64,${b64}`,
      modelo: this.modelo,
      qualidade: this.qualidade,
      referenciasUsadas: refs.map((r) => r.nome),
      prompt,
    };
  }

  /**
   * Mockup a partir só das imagens mandadas (Eduardo no Telegram, 15/12/2026).
   * Padrão do Herberth: FRENTE e COSTAS separadas + 1 CONJUNTO frente e costas
   * lado a lado. Sem ficha de produto: a peça é a das fotos, nada inventado.
   */
  static promptReferencias(vista: Vista | 'conjunto', instrucoes: string): string {
    const linhas = [
      'Photorealistic e-commerce product mockup of a professional work uniform garment, for a B2B uniform catalog.',
      'The garment is the one shown in the attached reference images (photos, sketches or flat drawings sent by the team). They are the source of truth: keep exactly the same cut, panels, colors, color blocking, collar, pockets, closures, trims, logo artwork and logo placement. Logos must be reproduced exactly, not redrawn or invented; do not add logos, text or details that are not in the references.',
      vista === 'conjunto'
        ? 'Show the FRONT view and the BACK view of the same garment side by side in one image (front on the left, back on the right), same scale, aligned, with even spacing.'
        : vista === 'costas'
          ? 'Show only the BACK view of the garment. If the references do not show the back, make a plain, coherent back with the same fabric, color and construction, without inventing logos or prints.'
          : 'Show only the FRONT view of the garment.',
      'Ghost-mannequin / invisible-mannequin style, garment centered and fully visible, on a plain light gray seamless studio background, soft even lighting, sharp details on seams, collar, cuffs, pockets and closures. No person, no hanger, no props, no watermark, no added text.',
    ];
    if (instrucoes) linhas.push(`Additional instructions from the team (Portuguese, follow them): ${instrucoes}`);
    return linhas.join('\n');
  }

  /** Gera frente, costas e conjunto (nessa ordem) a partir das imagens. 3 gerações. */
  async gerarDeReferencias(usuarioId: number, imagens: Array<{ tipo: string; bytes: Buffer; nome: string }>, instrucoes = '') {
    if (!this.chave) {
      throw new ServiceUnavailableException('Mockup com IA ainda não configurado: falta a chave da OpenAI — o administrador cola em Equipe virtual › Voz da equipe.');
    }
    const refs: Imagem[] = imagens
      .map((i) => ({ ...i, tipo: i.tipo.toLowerCase() === 'image/jpg' ? 'image/jpeg' : i.tipo.toLowerCase() }))
      .filter((i) => TIPOS_OK.includes(i.tipo) && i.bytes.length <= MAX_BYTES_REF)
      .slice(0, MAX_REFS);
    if (!refs.length) throw new BadRequestException('Mande a foto da peça em PNG, JPG ou WEBP (até 8 MB).');
    const instr = String(instrucoes || '').trim().slice(0, 1500);
    const saida: Array<{ vista: Vista | 'conjunto'; png: Buffer }> = [];
    for (const vista of ['frente', 'costas', 'conjunto'] as const) {
      this.conferirLimite(usuarioId);
      const t0 = Date.now();
      const b64 = await this.chamarEdicao(MockupIaService.promptReferencias(vista, instr), refs, vista === 'conjunto' ? '1536x1024' : undefined);
      this.log.log(`mockup IA (equipe): ${vista} · ${refs.length} ref · ${this.modelo}/${this.qualidade} · ${Math.round((Date.now() - t0) / 1000)}s · usuário ${usuarioId}`);
      saida.push({ vista, png: Buffer.from(b64, 'base64') });
    }
    return saida;
  }

  private async chamarGeracao(prompt: string): Promise<string> {
    const r = await fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.chave}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.modelo, prompt, n: 1, size: this.tamanho, quality: this.qualidade }),
      signal: AbortSignal.timeout(240_000),
    }).catch((e) => { throw new ServiceUnavailableException(`OpenAI não respondeu: ${e?.message || e}`); });
    return this.lerResposta(r);
  }

  private async chamarEdicao(prompt: string, refs: Imagem[], tamanho?: string): Promise<string> {
    const fd = new FormData();
    fd.append('model', this.modelo);
    fd.append('prompt', prompt);
    fd.append('n', '1');
    fd.append('size', tamanho || this.tamanho);
    fd.append('quality', this.qualidade);
    const ext: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
    for (const img of refs) {
      fd.append('image[]', new Blob([new Uint8Array(img.bytes)], { type: img.tipo }), `${img.nome}.${ext[img.tipo] || 'png'}`);
    }
    const r = await fetch('https://api.openai.com/v1/images/edits', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.chave}` },
      body: fd,
      signal: AbortSignal.timeout(240_000),
    }).catch((e) => { throw new ServiceUnavailableException(`OpenAI não respondeu: ${e?.message || e}`); });
    return this.lerResposta(r);
  }

  private async lerResposta(r: Response): Promise<string> {
    const corpo: any = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = String(corpo?.error?.message || r.statusText || 'erro');
      const code = String(corpo?.error?.code || corpo?.error?.type || '');
      this.log.warn(`OpenAI ${r.status} ${code}: ${msg}`);
      if (r.status === 401) throw new ServiceUnavailableException('A chave da OpenAI foi recusada (OPENAI_API_KEY inválida ou revogada).');
      if (code === 'insufficient_quota' || /quota|billing/i.test(msg)) throw new ServiceUnavailableException('A conta da OpenAI está sem crédito. Adicione saldo em platform.openai.com › Billing.');
      if (r.status === 429) throw new ServiceUnavailableException('A OpenAI está limitando as chamadas agora. Tente de novo em 1 minuto.');
      if (code === 'moderation_blocked' || /safety|moderation/i.test(msg)) throw new BadRequestException('A OpenAI recusou gerar esta imagem (filtro de conteúdo). Ajuste as instruções ou as referências.');
      throw new BadRequestException(`OpenAI: ${msg}`);
    }
    const b64 = corpo?.data?.[0]?.b64_json;
    if (!b64) throw new ServiceUnavailableException('A OpenAI não devolveu imagem.');
    return b64;
  }
}
