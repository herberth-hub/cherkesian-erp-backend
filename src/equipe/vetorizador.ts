/**
 * Vetorização de logos pelo Eduardo (15/12/2026): a HC já assina o Vectorizer.AI.
 * A imagem que chega no Telegram vai para a API e o vetor volta como arquivo.
 *
 * API (vectorizer.ai/api/documentation): POST /api/v1/vectorize, Basic auth
 * (API Id = usuário, API Secret = senha). 1 crédito por imagem em `production`;
 * outro formato do mesmo resultado sai por /api/v1/download com o X-Image-Token
 * (0,1 crédito) — por isso a 1ª chamada guarda o resultado por 1 dia (grátis).
 * `mode=test` não gasta crédito: serve só para conferir as chaves.
 */
export const CHAVES_VETOR = ['VECTORIZER_API_ID', 'VECTORIZER_API_SECRET'] as const;
export type ChaveVetor = (typeof CHAVES_VETOR)[number];

export const FORMATOS_VETOR = ['svg', 'pdf', 'eps', 'dxf', 'png'] as const;
export type FormatoVetor = (typeof FORMATOS_VETOR)[number];

const MIME: Record<FormatoVetor, string> = {
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  eps: 'application/postscript',
  dxf: 'application/dxf',
  png: 'image/png',
};
export const mimeVetor = (f: FormatoVetor) => MIME[f];

const BASE = 'https://api.vectorizer.ai/api/v1';
/** PNG 1×1 para testar as chaves em mode=test (não gasta crédito). */
const PNG_TESTE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export interface ArquivoVetor { formato: FormatoVetor; arquivo: Buffer }

export function formatoChaveVetor(k: ChaveVetor, v: string): string | null {
  if (/\s/.test(v)) return 'A chave não pode ter espaço. Copie de novo em vectorizer.ai › Conta › API Keys.';
  if (k === 'VECTORIZER_API_ID' && v.length < 4) return 'API Id incompleto.';
  if (k === 'VECTORIZER_API_SECRET' && v.length < 10) return 'API Secret incompleto.';
  return null;
}

/** Mensagem curta, em português, para os erros documentados da API. */
export function erroVetor(status: number, corpo: string): string {
  let code = 0;
  let msg = '';
  try { const j = JSON.parse(corpo) as { error?: { code?: number; message?: string } }; code = Number(j.error?.code) || 0; msg = String(j.error?.message ?? ''); } catch { /* corpo não-JSON */ }
  if (status === 401) return 'O Vectorizer.AI recusou as chaves (API Id ou API Secret errados, ou chave desativada). Cole de novo na tela Equipe virtual.';
  if (status === 402 && code === 1011) return 'Acabaram os créditos da API do Vectorizer.AI. Renove ou aumente o plano em vectorizer.ai.';
  if (status === 402 && code === 1008) return 'A conta do Vectorizer.AI não tem plano de API (o plano do site não vale para a API).';
  if (status === 402) return 'Assinatura do Vectorizer.AI com pagamento pendente.';
  if (status === 413) return 'Imagem grande demais para o Vectorizer.AI.';
  if (status === 429) return 'O Vectorizer.AI pediu para esperar (muitas imagens seguidas). Tente de novo em 1 minuto.';
  if (status === 400) return `O Vectorizer.AI não conseguiu ler a imagem${msg ? ` (${msg.trim()})` : ''}.`;
  return `Vectorizer.AI respondeu ${status}${msg ? `: ${msg.trim()}` : ''}.`;
}

export class Vetorizador {
  private chaves: Partial<Record<ChaveVetor, string>> = {};
  private daTela = new Set<ChaveVetor>();

  constructor(private readonly env: (k: string) => string | undefined = (k) => process.env[k], private readonly http: typeof fetch = (u, i) => fetch(u, i)) {}

  /** Chave colada na tela (vale mais que a do Render). null = volta à do Render. */
  definirChave(k: ChaveVetor, v: string | null) {
    if (v) { this.chaves[k] = v; this.daTela.add(k); } else { delete this.chaves[k]; this.daTela.delete(k); }
  }

  private chave(k: ChaveVetor): string {
    return (this.chaves[k] || this.env(k) || '').trim();
  }

  origemChave(k: ChaveVetor): 'erp' | 'env' | null {
    if (this.daTela.has(k)) return 'erp';
    return (this.env(k) || '').trim() ? 'env' : null;
  }

  get pronto(): boolean {
    return !!(this.chave('VECTORIZER_API_ID') && this.chave('VECTORIZER_API_SECRET'));
  }

  private auth(id = this.chave('VECTORIZER_API_ID'), secret = this.chave('VECTORIZER_API_SECRET')) {
    return 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64');
  }

  /** Confere as chaves sem gastar crédito (mode=test). Lança com a mensagem do erro. */
  async testar(id: string, secret: string): Promise<void> {
    const fd = new FormData();
    fd.append('image.base64', PNG_TESTE);
    fd.append('mode', 'test');
    const r = await this.http(`${BASE}/vectorize`, { method: 'POST', headers: { Authorization: this.auth(id, secret) }, body: fd });
    if (!r.ok) throw new Error(erroVetor(r.status, await r.text()));
  }

  /** Créditos restantes (GET /account). */
  async creditos(): Promise<number | null> {
    if (!this.pronto) return null;
    const r = await this.http(`${BASE}/account`, { headers: { Authorization: this.auth() } });
    if (!r.ok) throw new Error(erroVetor(r.status, await r.text()));
    const j = (await r.json()) as { credits?: number };
    return typeof j.credits === 'number' ? j.credits : null;
  }

  /**
   * Vetoriza a imagem (1 crédito) no 1º formato e baixa os demais do mesmo
   * resultado (0,1 crédito cada). Devolve os arquivos na ordem pedida.
   */
  async vetorizar(imagem: Buffer, nome: string, mediaType: string, formatos: FormatoVetor[]): Promise<{ arquivos: ArquivoVetor[]; creditosGastos: number; teste?: boolean }> {
    if (!this.pronto) throw new Error('Faltam as chaves do Vectorizer.AI (API Id e API Secret) na tela Equipe virtual.');
    const lista = [...new Set(formatos.length ? formatos : (['svg'] as FormatoVetor[]))];
    const pedir = (modo: 'production' | 'test', formato: FormatoVetor, guardar: boolean) => {
      const fd = new FormData();
      fd.append('image', new Blob([new Uint8Array(imagem)], { type: mediaType || 'application/octet-stream' }), nome || 'imagem');
      fd.append('mode', modo);
      fd.append('output.file_format', formato);
      if (guardar) fd.append('policy.retention_days', '1');
      return this.http(`${BASE}/vectorize`, { method: 'POST', headers: { Authorization: this.auth() }, body: fd });
    };
    const r = await pedir('production', lista[0], lista.length > 1);
    if (!r.ok) {
      const corpo = await r.text();
      // HOMOLOGAÇÃO (15/12/2026): a conta ainda é só do site, sem plano de API
      // (402/1008). Em vez de parar, roda em mode=test — grátis, com marca
      // d'água — um formato por chamada. Contratado o plano, sai sem marca sem
      // mexer em nada.
      if (r.status === 402 && /"code"\s*:\s*1008\b/.test(corpo)) {
        const arquivos: ArquivoVetor[] = [];
        for (const f of lista) {
          const rt = await pedir('test', f, false);
          if (!rt.ok) throw new Error(erroVetor(rt.status, await rt.text()));
          arquivos.push({ formato: f, arquivo: Buffer.from(await rt.arrayBuffer()) });
        }
        return { arquivos, creditosGastos: 0, teste: true };
      }
      throw new Error(erroVetor(r.status, corpo));
    }
    let gastos = Number(r.headers.get('x-credits-charged')) || 0;
    const arquivos: ArquivoVetor[] = [{ formato: lista[0], arquivo: Buffer.from(await r.arrayBuffer()) }];
    const token = r.headers.get('x-image-token');
    for (const f of lista.slice(1)) {
      if (!token) break;
      const d = new FormData();
      d.append('image.token', token);
      d.append('output.file_format', f);
      const rd = await this.http(`${BASE}/download`, { method: 'POST', headers: { Authorization: this.auth() }, body: d });
      if (!rd.ok) throw new Error(erroVetor(rd.status, await rd.text()));
      gastos += Number(rd.headers.get('x-credits-charged')) || 0;
      arquivos.push({ formato: f, arquivo: Buffer.from(await rd.arrayBuffer()) });
    }
    return { arquivos, creditosGastos: Math.round(gastos * 1000) / 1000 };
  }
}
