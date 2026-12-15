/**
 * Leitura do XML da NF-e que o fornecedor manda por e-mail — a PROVA da conta.
 *
 * Só campos estruturados do XML (nada interpretado pela IA): chave de 44 dígitos
 * (com dígito verificador conferido), emitente, destinatário, número, valor e
 * duplicatas (vencimento + valor de cada parcela).
 */

export interface DuplicataNfe { numero: string; vencimento: string; valor: number }

export interface NfeLida {
  chave: string;
  numero: string;
  serie: string;
  emitenteCnpj: string;
  emitenteNome: string;
  destinatarioCnpj: string;
  valor: number;
  emissao: string | null;
  /** 1 = saída do emitente (venda para nós). */
  tipo: string;
  duplicatas: DuplicataNfe[];
}

const so = (s: string) => s.replace(/\D/g, '');

function tag(xml: string, nome: string): string {
  const m = new RegExp(`<(?:\\w+:)?${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${nome}>`).exec(xml);
  return m ? m[1].trim() : '';
}

function bloco(xml: string, nome: string): string {
  return tag(xml, nome);
}

function todos(xml: string, nome: string): string[] {
  const re = new RegExp(`<(?:\\w+:)?${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${nome}>`, 'g');
  return [...xml.matchAll(re)].map((m) => m[1]);
}

/** Dígito verificador da chave de acesso (módulo 11, pesos 2..9 da direita p/ esquerda). */
export function chaveNfeValida(chave: string): boolean {
  const c = so(chave);
  if (c.length !== 44) return false;
  let soma = 0;
  let peso = 2;
  for (let i = 42; i >= 0; i--) {
    soma += Number(c[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  const resto = soma % 11;
  const dv = resto < 2 ? 0 : 11 - resto;
  return dv === Number(c[43]);
}

const dec = (s: string) => {
  const n = Number(String(s).replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

/** null quando não é um XML de NF-e com chave válida. */
export function lerNfeXml(xml: string): NfeLida | null {
  if (!/<(?:\w+:)?infNFe\b/.test(xml)) return null;
  const id = /<(?:\w+:)?infNFe[^>]*\bId="NFe(\d{44})"/.exec(xml)?.[1] ?? so(tag(xml, 'chNFe'));
  if (!chaveNfeValida(id)) return null;
  const emit = bloco(xml, 'emit');
  const dest = bloco(xml, 'dest');
  const ide = bloco(xml, 'ide');
  const tot = bloco(xml, 'ICMSTot');
  const cobr = bloco(xml, 'cobr');
  const duplicatas = todos(cobr, 'dup').map((d) => ({ numero: tag(d, 'nDup'), vencimento: tag(d, 'dVenc'), valor: dec(tag(d, 'vDup')) }))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.vencimento) && d.valor > 0);
  return {
    chave: id,
    numero: tag(ide, 'nNF'),
    serie: tag(ide, 'serie'),
    emitenteCnpj: so(tag(emit, 'CNPJ') || tag(emit, 'CPF')),
    emitenteNome: tag(emit, 'xNome').replace(/&amp;/g, '&'),
    destinatarioCnpj: so(tag(dest, 'CNPJ') || tag(dest, 'CPF')),
    valor: dec(tag(tot, 'vNF')),
    emissao: (tag(ide, 'dhEmi') || tag(ide, 'dEmi')).slice(0, 10) || null,
    tipo: tag(ide, 'tpNF'),
    duplicatas,
  };
}

/** Linha digitável de boleto (47 dígitos; 48 de concessionária) escrita no texto. */
export function linhaDigitavel(texto: string): string | null {
  const m = /(\d{5}[.\s]?\d{5}\s?\d{5}[.\s]?\d{6}\s?\d{5}[.\s]?\d{6}\s?\d\s?\d{14})/.exec(texto)
    ?? /(\d{11}[-\s]?\d\s?\d{11}[-\s]?\d\s?\d{11}[-\s]?\d\s?\d{11}[-\s]?\d)/.exec(texto);
  return m ? so(m[1]) : null;
}
