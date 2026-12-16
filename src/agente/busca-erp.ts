/**
 * Busca tolerante para os robôs (Telegram/assistente): sem acento, sem caixa e
 * entendendo código escrito de qualquer jeito. Antes a busca de produto só olhava
 * descrição/categoria — "PRD-CAL-0007" (o código impresso na etiqueta) não achava
 * a calça que estava no ERP, e o robô pedia o preço que o cadastro já tinha.
 */

/** minúsculas, sem acento, espaços simples. */
export const normTxt = (v: unknown) =>
  String(v ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Só letras e dígitos (código/CNPJ escrito com ou sem traço, ponto, barra). */
export const normCod = (v: unknown) => normTxt(v).replace(/[^a-z0-9]/g, '');

const digitos = (v: unknown) => String(v ?? '').replace(/\D/g, '');

export interface ProdutoBusca {
  id: number;
  codigo: string;
  referencia?: string | null;
  descricao: string;
  categoria?: string | null;
  cor?: string | null;
  marca?: string | null;
  clienteGrupo?: string | null;
}

/**
 * Pontua um produto para a busca. 0 = não serve.
 * Código exato (com ou sem traço, com ou sem o prefixo PRD) vale mais que tudo;
 * depois o fim do código ("CAL-0007", "0007"); depois todas as palavras no texto.
 */
export function pontuarProduto(p: ProdutoBusca, busca: string): number {
  const b = normCod(busca);
  if (!b) return 0;
  const cod = normCod(p.codigo);
  const ref = normCod(p.referencia);
  if (b === cod || b === ref || 'prd' + b === cod) return 100;
  // "CAL-0007" ou "0007": fim do código. Exige ao menos 3 caracteres e um dígito
  // para "cal" não casar com todas as calças pelo código.
  if (b.length >= 3 && /\d/.test(b) && (cod.endsWith(b) || (ref && ref.endsWith(b)))) return 80;
  const texto = normTxt([p.codigo, p.referencia, p.descricao, p.categoria, p.cor, p.marca, p.clienteGrupo].filter(Boolean).join(' '));
  const textoCod = normCod(texto);
  const palavras = normTxt(busca).split(' ').filter((w) => w.length >= 2);
  if (!palavras.length) return 0;
  const achadas = palavras.filter((w) => texto.includes(w) || (/\d/.test(w) && textoCod.includes(normCod(w))));
  if (achadas.length === palavras.length) return 60;
  // Maioria das palavras (descrição de foto nunca bate 100% com o cadastro).
  if (palavras.length >= 3 && achadas.length / palavras.length >= 0.75) return 30;
  return 0;
}

export function buscarProdutos<T extends ProdutoBusca>(lista: T[], busca: string | undefined, limite: number): T[] {
  if (!busca?.trim()) return lista.slice(0, limite);
  return lista
    .map((p) => ({ p, s: pontuarProduto(p, busca) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.p.codigo.localeCompare(b.p.codigo))
    .slice(0, limite)
    .map((x) => x.p);
}

export interface ClienteBusca {
  id: number;
  nome: string;
  fantasia?: string | null;
  cnpjCpf?: string | null;
  cidadeUf?: string | null;
  municipio?: string | null;
}

/** Cliente casa por id, CNPJ/CPF (só dígitos), nome ou fantasia (sem acento), cidade. */
export function pontuarCliente(c: ClienteBusca, busca: string): number {
  const txt = String(busca ?? '').trim();
  if (!txt) return 0;
  const dig = digitos(txt);
  const doc = digitos(c.cnpjCpf);
  if (dig.length >= 11 && doc && (doc === dig || doc.startsWith(dig))) return 100;
  // CNPJ só da raiz (8 dígitos) = todas as filiais daquela empresa.
  if (dig.length === 8 && doc.startsWith(dig) && dig === txt.replace(/\D/g, '') && /^[\d.\-/ ]+$/.test(txt)) return 90;
  const nome = normTxt(c.nome);
  const fant = normTxt(c.fantasia);
  const b = normTxt(txt);
  if (b === nome || (fant && b === fant)) return 95;
  const texto = normTxt([c.nome, c.fantasia, c.cidadeUf, c.municipio].filter(Boolean).join(' '));
  const palavras = b.split(' ').filter((w) => w.length >= 2);
  if (palavras.length && palavras.every((w) => texto.includes(w))) return 60;
  return 0;
}

export function buscarClientes<T extends ClienteBusca>(lista: T[], busca: string | undefined, limite: number): T[] {
  if (!busca?.trim()) return lista.slice(0, limite);
  return lista
    .map((c) => ({ c, s: pontuarCliente(c, busca) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.c.nome.localeCompare(b.c.nome))
    .slice(0, limite)
    .map((x) => x.c);
}
