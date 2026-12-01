/**
 * API DO CORA — Integração Direta (mTLS).
 *
 * Autenticação: POST {base}/token com `grant_type=client_credentials` e o
 * client_id no corpo, apresentando CERTIFICADO + CHAVE PRIVADA na conexão
 * (mutual TLS). O token vale 24h, então fica em memória e só é renovado
 * quando falta pouco.
 *
 * Base (Integração Direta):
 *   produção     https://matls-clients.api.cora.com.br
 *   homologação  https://matls-clients.api.stage.cora.com.br
 *
 * CREDENCIAIS NUNCA FICAM NO BANCO NEM NO CÓDIGO. Elas vêm do ambiente
 * (Render), onde só o Herberth coloca:
 *   CORA_CLIENT_ID    client id da integração
 *   CORA_CERT_PEM     conteúdo do certificate.pem
 *   CORA_KEY_PEM      conteúdo da private-key.key
 *   CORA_AMBIENTE     producao | homologacao   (padrão: producao)
 *
 * Chave privada em variável de ambiente costuma chegar com os "\n" escapados
 * (é o que acontece ao colar um PEM num campo de uma linha), então eles são
 * desescapados aqui — sem isso o TLS falha com uma mensagem que não ajuda
 * ninguém.
 */
import { Agent } from 'https';
import { request } from 'https';
import { ExtratoDoBanco, FonteExtratoApi } from './extrato-fonte';
import { CoraExtratoResposta, diaIso, traduzirExtratoCora } from './cora.traducao';
// A conferência de PEM e a validade do certificado são iguais em todo banco e
// moram em `credencial-mtls.ts`. Reexportadas aqui porque o serviço e os testes
// já as importavam deste arquivo desde antes do Santander existir.
import { conferirPem, normalizarPem, validadeDoCertificado } from './credencial-mtls';

export { conferirPem, normalizarPem, validadeDoCertificado } from './credencial-mtls';
export type { ValidadeCertificado } from './credencial-mtls';

const BASES: Record<string, string> = {
  producao: 'https://matls-clients.api.cora.com.br',
  homologacao: 'https://matls-clients.api.stage.cora.com.br',
};

export interface CoraCredenciais {
  clientId: string;
  certPem: string;
  keyPem: string;
  ambiente?: string;
  /** Só para teste/override: a base já pronta. */
  baseUrl?: string;
}

/**
 * UMA CREDENCIAL POR CONTA.
 *
 * No Cora, cada conta (cada CNPJ) tem a sua própria Integração Direta: client
 * id, certificado e chave diferentes. Uma credencial não abre a conta da
 * outra — provado na prática, a primeira credencial só respondia pelo CNPJ
 * 45704956000293.
 *
 * Então o nome da variável carrega o CNPJ da conta:
 *
 *   CORA_45704956000293_CLIENT_ID / _CERT_PEM / _KEY_PEM
 *
 * O CNPJ já está no cadastro da conta bancária, então o sistema sabe sozinho
 * qual variável procurar — e a tela mostra o nome exato para copiar.
 *
 * As variáveis SEM CNPJ (CORA_CLIENT_ID…) continuam valendo como padrão, para
 * a primeira conta, que já estava configurada assim. Quem tem credencial
 * própria ignora o padrão.
 */
export function prefixoDoCnpj(cnpj?: string | null): string {
  const d = String(cnpj ?? '').replace(/\D/g, '');
  return d ? `CORA_${d}_` : 'CORA_';
}

/** Os três nomes de variável desta conta, para a tela mandar copiar. */
export function nomesDasVariaveis(cnpj?: string | null): { clientId: string; cert: string; key: string } {
  const p = prefixoDoCnpj(cnpj);
  return { clientId: `${p}CLIENT_ID`, cert: `${p}CERT_PEM`, key: `${p}KEY_PEM` };
}

/**
 * As variáveis desta conta como LISTA, com o que cada uma é.
 *
 * É lista e não objeto de três campos porque banco nenhum combinou de ter as
 * mesmas credenciais: o Cora pede client id + certificado + chave, e o
 * Bradesco pede client id + client SECRET + certificado + chave. A tela
 * percorre a lista, então um banco com quatro variáveis não exige mexer nela.
 */
export function listaDasVariaveis(cnpj?: string | null): Array<{ nome: string; oQueE: string }> {
  const n = nomesDasVariaveis(cnpj);
  return [
    { nome: n.clientId, oQueE: 'client id da Integração Direta' },
    { nome: n.cert, oQueE: 'certificate.pem, em base64' },
    { nome: n.key, oQueE: 'private-key.key, em base64' },
  ];
}

function lerPrefixo(env: NodeJS.ProcessEnv, prefixo: string): CoraCredenciais | null {
  const clientId = String(env[`${prefixo}CLIENT_ID`] ?? '').trim();
  const certPem = normalizarPem(env[`${prefixo}CERT_PEM`]);
  const keyPem = normalizarPem(env[`${prefixo}KEY_PEM`]);
  if (!clientId || !certPem || !keyPem) return null;
  return {
    clientId, certPem, keyPem,
    ambiente: String(env[`${prefixo}AMBIENTE`] ?? env.CORA_AMBIENTE ?? 'producao').trim() || 'producao',
  };
}

/**
 * Lê as credenciais da conta. Devolve null (em vez de explodir) quando não há
 * nada configurado: a ausência de integração não é erro, é só uma conta que
 * ainda importa OFX na mão.
 */
export function credenciaisDoAmbiente(env: NodeJS.ProcessEnv = process.env, cnpj?: string | null): CoraCredenciais | null {
  const proprias = cnpj ? lerPrefixo(env, prefixoDoCnpj(cnpj)) : null;
  return proprias ?? lerPrefixo(env, 'CORA_');
}

/** Esta conta tem credencial PRÓPRIA (não está usando a padrão)? */
export function temCredencialPropria(env: NodeJS.ProcessEnv = process.env, cnpj?: string | null): boolean {
  return !!cnpj && lerPrefixo(env, prefixoDoCnpj(cnpj)) !== null;
}

/** O que falta configurar, em português, para a tela poder dizer. */
export function oQueFalta(env: NodeJS.ProcessEnv = process.env, cnpj?: string | null): string[] {
  const n = nomesDasVariaveis(cnpj);
  const p = prefixoDoCnpj(cnpj);
  const faltas: string[] = [];
  if (!String(env[`${p}CLIENT_ID`] ?? '').trim()) faltas.push(`${n.clientId} (client id da integração)`);
  if (!normalizarPem(env[`${p}CERT_PEM`])) faltas.push(`${n.cert} (conteúdo do certificate.pem)`);
  if (!normalizarPem(env[`${p}KEY_PEM`])) faltas.push(`${n.key} (conteúdo da private-key.key)`);
  return faltas;
}

type Resposta = { status: number; corpo: string };

/** O boleto como a API do Cora devolve (só o que o ERP usa). Valores em centavos. */
export interface CoraCobranca {
  id: string;
  status: string; // DRAFT | OPEN | IN_PAYMENT | PAID | LATE | CANCELLED
  code?: string | null;
  total_amount?: number;
  total_paid?: number | null;
  occurrence_date?: string | null;
  payment_terms?: { due_date?: string };
  payment_options?: { bank_slip?: { barcode?: string; digitable?: string; our_number?: string; url?: string; registered?: boolean } };
  payments?: Array<{ id?: string; total_paid?: number; finalized_at?: string; method?: string }>;
  pix?: { emv?: string };
}

export class CoraFonte implements FonteExtratoApi {
  readonly nome = 'Cora';
  private readonly base: string;
  private readonly agente: Agent;
  private token: { valor: string; expiraEm: number } | null = null;

  constructor(private readonly cred: CoraCredenciais) {
    const amb = (cred.ambiente ?? 'producao').toLowerCase();
    this.base = cred.baseUrl ?? BASES[amb] ?? BASES.producao;
    // Confere ANTES de montar o agente: o erro do OpenSSL é indecifrável, e
    // montar com PEM quebrado estoura lá no meio da conexão.
    const problemas = [conferirPem(cred.certPem, 'certificado'), conferirPem(cred.keyPem, 'chave')].filter(Boolean);
    if (problemas.length) {
      throw new Error(`A credencial do Cora está mal colada — ${problemas.join('; ')}.`);
    }
    try {
      // O certificado identifica a empresa na conexão: é o mTLS do Cora.
      this.agente = new Agent({ cert: cred.certPem, key: cred.keyPem, keepAlive: true });
    } catch (e) {
      throw new Error(`O certificado ou a chave do Cora não foram aceitos: ${(e as Error).message}`);
    }
  }

  /** Token em cache; renova faltando 5 min para vencer. */
  private async autenticar(): Promise<string> {
    const agora = Date.now();
    if (this.token && this.token.expiraEm - 300_000 > agora) return this.token.valor;
    const corpo = new URLSearchParams({ grant_type: 'client_credentials', client_id: this.cred.clientId }).toString();
    const r = await this.http('POST', '/token', corpo, { 'Content-Type': 'application/x-www-form-urlencoded' });
    if (r.status !== 200) {
      // Credencial vencida é a causa MAIS PROVÁVEL de uma integração que
      // funcionava parar do nada — então a mensagem diz isso antes de mandar
      // conferir client id e ambiente.
      const v = validadeDoCertificado(this.cred.certPem);
      if (v?.vencido) {
        throw new Error(
          `A credencial do Cora VENCEU em ${v.vence.toLocaleDateString('pt-BR')}. ` +
          'Gere uma nova no Cora Web (Integrações via APIs › Integração Direta › Ambiente de produção) e atualize CORA_CERT_PEM e CORA_KEY_PEM.',
        );
      }
      throw new Error(`Cora recusou a autenticação (HTTP ${r.status}). Confira o client id, o certificado e o ambiente (${this.cred.ambiente}).`);
    }
    let json: { access_token?: string; expires_in?: number };
    try { json = JSON.parse(r.corpo); } catch { throw new Error('Cora devolveu uma resposta de token que não é JSON.'); }
    if (!json.access_token) throw new Error('Cora não devolveu access_token.');
    const dura = Number(json.expires_in ?? 86_400) * 1000;
    this.token = { valor: json.access_token, expiraEm: agora + dura };
    return this.token.valor;
  }

  private async autenticado(metodo: 'GET' | 'POST', caminho: string, corpo: string | null = null, extra: Record<string, string> = {}): Promise<Resposta> {
    const token = await this.autenticar();
    return this.http(metodo, caminho, corpo, { Authorization: `Bearer ${token}`, Accept: 'application/json', ...extra });
  }

  /**
   * Emite um boleto (com PIX) na conta. `chave` é a Idempotency-Key (UUID):
   * repetir a mesma chave devolve o mesmo boleto em vez de criar outro.
   */
  async emitirCobranca(corpo: Record<string, unknown>, chave: string): Promise<CoraCobranca> {
    const r = await this.autenticado('POST', '/v2/invoices/', JSON.stringify(corpo), { 'Content-Type': 'application/json', 'Idempotency-Key': chave });
    if (r.status < 200 || r.status >= 300) throw new Error(`Cora recusou a emissão do boleto (HTTP ${r.status}): ${r.corpo.slice(0, 300)}`);
    try { return JSON.parse(r.corpo) as CoraCobranca; } catch { throw new Error('Cora devolveu um boleto que não é JSON.'); }
  }

  /** Situação atual de um boleto emitido na conta (OPEN, PAID, CANCELLED…). */
  async consultarCobranca(id: string): Promise<CoraCobranca> {
    const r = await this.autenticado('GET', `/v2/invoices/${encodeURIComponent(id)}`);
    if (r.status !== 200) throw new Error(`Cora recusou a consulta do boleto ${id} (HTTP ${r.status}).`);
    try { return JSON.parse(r.corpo) as CoraCobranca; } catch { throw new Error('Cora devolveu um boleto que não é JSON.'); }
  }

  private http(metodo: string, caminho: string, corpo: string | null, headers: Record<string, string>): Promise<Resposta> {
    const url = new URL(this.base + caminho);
    return new Promise((ok, falha) => {
      const req = request(
        {
          method: metodo,
          host: url.hostname,
          path: url.pathname + url.search,
          agent: this.agente,
          headers: { ...headers, ...(corpo ? { 'Content-Length': Buffer.byteLength(corpo) } : {}) },
          timeout: 30_000,
        },
        (res) => {
          const partes: Buffer[] = [];
          res.on('data', (c: Buffer) => partes.push(c));
          res.on('end', () => ok({ status: res.statusCode ?? 0, corpo: Buffer.concat(partes).toString('utf8') }));
        },
      );
      req.on('timeout', () => { req.destroy(new Error('Cora não respondeu em 30s.')); });
      req.on('error', (e) => falha(new Error(`Falha ao falar com o Cora: ${e.message}`)));
      if (corpo) req.write(corpo);
      req.end();
    });
  }

  async buscar(de: Date, ate: Date): Promise<ExtratoDoBanco> {
    // Uma página pode não dar conta de um mês movimentado: busca até acabar.
    const lancamentos: ExtratoDoBanco['lancamentos'] = [];
    let resumo: ExtratoDoBanco | null = null;
    for (let pagina = 1; pagina <= 50; pagina++) {
      const q = new URLSearchParams({ start: diaIso(de), end: diaIso(ate), page: String(pagina), perPage: '500' });
      const r = await this.autenticado('GET', `/bank-statement/statement?${q.toString()}`);
      if (r.status !== 200) throw new Error(`Cora recusou a consulta de extrato (HTTP ${r.status}).`);
      let json: CoraExtratoResposta;
      try { json = JSON.parse(r.corpo); } catch { throw new Error('Cora devolveu um extrato que não é JSON.'); }
      const pedaco = traduzirExtratoCora(json);
      if (!resumo) resumo = pedaco;
      lancamentos.push(...pedaco.lancamentos);
      // Página incompleta = acabou. (`entries` vazio também para aqui.)
      if ((json.entries?.length ?? 0) < 500) break;
    }
    return {
      lancamentos,
      periodoIni: resumo?.periodoIni ?? de,
      periodoFim: resumo?.periodoFim ?? ate,
      saldo: resumo?.saldo ?? null,
      saldoEm: resumo?.saldoEm ?? null,
      titularDocumento: resumo?.titularDocumento ?? null,
      titularNome: resumo?.titularNome ?? null,
    };
  }

  async saldo(): Promise<number | null> {
    const r = await this.autenticado('GET', '/third-party/account/balance');
    if (r.status !== 200) throw new Error(`Cora recusou a consulta de saldo (HTTP ${r.status}).`);
    try {
      const j = JSON.parse(r.corpo) as { balance?: number | string };
      if (j.balance == null) return null;
      return Number(j.balance) / 100; // a API devolve centavos
    } catch { throw new Error('Cora devolveu um saldo que não é JSON.'); }
  }
}
