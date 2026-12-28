/**
 * REENVIAR nota rejeitada — regra pura (sem banco, sem rede), para ser testável.
 *
 * Cenário: a SEFAZ rejeitou a nota (ex.: "IE do destinatário não informada"),
 * o usuário corrigiu o CADASTRO e quer mandar a MESMA nota de novo, com o mesmo
 * número, sem excluir e refazer a emissão pela expedição.
 *
 * O reenvio parte do payload que foi enviado da primeira vez (itens, impostos,
 * transporte, cobrança) e REAPLICA por cima o que vem do cadastro do
 * destinatário — que é onde quase toda rejeição se resolve. O que NÃO é
 * reaplicado (itens, CFOP, alíquotas) depende de recalcular a nota inteira; se a
 * correção mexe nisso, o caminho continua sendo cancelar o envio e emitir de novo.
 */

const digitos = (v?: string | null) => (v ?? '').replace(/\D/g, '');

export interface CadastroDestinatario {
  nome?: string | null;
  cnpjCpf?: string | null;
  inscricaoEstadual?: string | null;
  indicadorIE?: number | null;
  logradouro?: string | null;
  numeroEndereco?: string | null;
  bairro?: string | null;
  municipio?: string | null;
  uf?: string | null;
  cep?: string | null;
}

/**
 * Campos do DESTINATÁRIO no payload da Focus, a partir do cadastro.
 * É a mesma regra usada na emissão (montarPayload chama esta função) — o
 * reenvio não pode ter uma regra de IE diferente da emissão.
 */
export function camposDestinatario(c: CadastroDestinatario): Record<string, unknown> {
  const doc = digitos(c.cnpjCpf);
  // A SEFAZ só aceita a tag IE com 2-14 dígitos.
  const ie = digitos(c.inscricaoEstadual || '');
  const ieValida = ie.length >= 2 && ie.length <= 14;
  let indicador = c.indicadorIE ?? 9;
  if (!ieValida && indicador === 1) indicador = 9; // sem IE não pode ser "Contribuinte"
  // A tag IE SÓ vai quando o destinatário é contribuinte (indicador 1). Isento (2) e
  // não contribuinte (9) com IE preenchida é rejeição na SEFAZ.
  const enviaIe = ieValida && indicador === 1;
  return {
    // SEFAZ limita xNome (destinatário) a 60 caracteres — trunca p/ não rejeitar.
    nome_destinatario: (c.nome || '').trim().slice(0, 60),
    [doc.length === 11 ? 'cpf_destinatario' : 'cnpj_destinatario']: doc,
    inscricao_estadual_destinatario: enviaIe ? ie : null,
    indicador_inscricao_estadual_destinatario: indicador,
    logradouro_destinatario: c.logradouro,
    numero_destinatario: c.numeroEndereco,
    bairro_destinatario: c.bairro,
    municipio_destinatario: c.municipio,
    uf_destinatario: c.uf,
    cep_destinatario: digitos(c.cep),
  };
}

export interface PreparoReenvio {
  payload: Record<string, unknown>;
  /** O que mudou em relação ao envio rejeitado, em português, para mostrar a quem clicou. */
  alteracoes: string[];
  /** Preenchido quando NÃO dá para reenviar — o texto explica o caminho. */
  bloqueio?: string;
}

const ROTULO: Record<string, string> = {
  nome_destinatario: 'Nome',
  cnpj_destinatario: 'CNPJ',
  cpf_destinatario: 'CPF',
  inscricao_estadual_destinatario: 'Inscrição estadual',
  indicador_inscricao_estadual_destinatario: 'Indicador de IE',
  logradouro_destinatario: 'Logradouro',
  numero_destinatario: 'Número',
  bairro_destinatario: 'Bairro',
  municipio_destinatario: 'Município',
  uf_destinatario: 'UF',
  cep_destinatario: 'CEP',
};
const INDICADOR: Record<string, string> = { '1': 'contribuinte', '2': 'isento', '9': 'não contribuinte' };

const txt = (chave: string, v: unknown): string => {
  if (v == null || v === '') return '(vazio)';
  if (chave === 'indicador_inscricao_estadual_destinatario') return INDICADOR[String(v)] ?? String(v);
  return String(v);
};

/** Data de hoje no fuso de São Paulo (AAAA-MM-DD) — é o fuso da emissão. */
export function hojeSaoPaulo(agora: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(agora);
}

const br = (iso: string) => iso.split('-').reverse().join('/');

export function prepararReenvio(payloadOriginal: unknown, cadastro: CadastroDestinatario | null, agora: Date): PreparoReenvio {
  const vazio = { payload: {}, alteracoes: [] as string[] };
  if (!payloadOriginal || typeof payloadOriginal !== 'object' || Array.isArray(payloadOriginal)) {
    return { ...vazio, bloqueio: 'Esta nota não guardou os dados do envio original — não há o que reenviar. Use "Excluir" e emita de novo.' };
  }
  const payload = JSON.parse(JSON.stringify(payloadOriginal)) as Record<string, unknown>;
  const itens = payload['items'];
  if (!Array.isArray(itens) || !itens.length) {
    return { ...vazio, bloqueio: 'O envio original desta nota não tem itens — não há o que reenviar. Use "Excluir" e emita de novo.' };
  }
  const alteracoes: string[] = [];

  if (cadastro) {
    const ufAntes = String(payload['uf_destinatario'] ?? '').toUpperCase();
    const ufAgora = String(cadastro.uf ?? '').toUpperCase();
    // CFOP (5xxx/6xxx) e alíquota de ICMS dos itens saem da UF. Trocar só o
    // endereço deixaria a nota com imposto de um estado e destinatário de outro.
    if (ufAntes && ufAgora && ufAntes !== ufAgora) {
      return { ...vazio, bloqueio: `A UF do destinatário mudou de ${ufAntes} para ${ufAgora}. CFOP e ICMS dependem da UF e precisam ser recalculados — use "Excluir" e emita a nota de novo.` };
    }
    const novos = camposDestinatario(cadastro);
    // O documento pode ter mudado de tipo (CPF↔CNPJ): a chave antiga não pode sobrar.
    for (const k of ['cnpj_destinatario', 'cpf_destinatario']) {
      if (k in payload && !(k in novos)) {
        alteracoes.push(`${ROTULO[k]}: ${txt(k, payload[k])} → removido`);
        delete payload[k];
      }
    }
    for (const [k, v] of Object.entries(novos)) {
      const antes = payload[k];
      if ((antes ?? null) !== (v ?? null) && String(antes ?? '') !== String(v ?? '')) {
        alteracoes.push(`${ROTULO[k] ?? k}: ${txt(k, antes)} → ${txt(k, v)}`);
      }
      payload[k] = v;
    }
  }

  // A nota está sendo emitida AGORA: a data do envio rejeitado não vale mais
  // (a SEFAZ recusa emissão muito atrasada).
  payload['data_emissao'] = agora.toISOString();
  if (payload['data_entrada_saida']) payload['data_entrada_saida'] = agora.toISOString();

  // Duplicata não pode vencer antes da emissão. Um título "à vista" de uma nota
  // rejeitada ontem ficaria com vencimento anterior à nova data de emissão.
  const hoje = hojeSaoPaulo(agora);
  const dups = payload['duplicatas'];
  if (Array.isArray(dups)) {
    let mexeu = false;
    for (const d of dups as Array<Record<string, unknown>>) {
      const v = String(d['data_vencimento'] ?? '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(v) && v < hoje) {
        alteracoes.push(`Vencimento da duplicata ${String(d['numero'] ?? '')}: ${br(v)} → ${br(hoje)} (não pode ser anterior à emissão)`);
        d['data_vencimento'] = hoje;
        mexeu = true;
      }
    }
    // O mesmo vencimento vai escrito nas informações complementares — mantém coerente.
    const info = payload['informacoes_adicionais_contribuinte'];
    if (mexeu && typeof info === 'string') {
      const lista = (dups as Array<Record<string, unknown>>).map((d) => br(String(d['data_vencimento'] ?? ''))).join(', ');
      // Formato novo ("PARCELAMENTO: parcela 1/3 R$ x venc. dd/mm/aaaa; …"): troca
      // a data de cada parcela, na ordem das duplicatas.
      let i = 0;
      const novas = (dups as Array<Record<string, unknown>>).map((d) => br(String(d['data_vencimento'] ?? '')));
      payload['informacoes_adicionais_contribuinte'] = info
        .replace(/Vencimento: \d{2}\/\d{2}\/\d{4}(?:, \d{2}\/\d{2}\/\d{4})*/, `Vencimento: ${lista}`)
        .replace(/(parcela \d+\/\d+ R\$ [\d.,]+ venc\. )\d{2}\/\d{2}\/\d{4}/g, (m, pre: string) => (i < novas.length ? pre + novas[i++] : m));
    }
  }

  return { payload, alteracoes };
}
