/**
 * POLÍTICA DE EXPEDIÇÃO — o texto das regras, num lugar só.
 *
 * A tela (Expedição › Política de expedição) e o PDF que fica afixado no setor
 * leem daqui. Se cada um tivesse a sua redação, o papel na parede e o sistema
 * acabariam dizendo coisas diferentes na primeira alteração.
 *
 * As embalagens e os limites vêm do cadastro/sistema — o texto não os repete de
 * cabeça: mudou a caixa-padrão ou o teto da bipagem, a política muda junto.
 */
export interface EmbalagemDaPolitica {
  tipo: string;
  nome: string;
  pesoVazio: unknown;
  comprimento: unknown;
  largura: unknown;
  altura: unknown;
  capacidade?: unknown;
}
export interface RegraPolitica { titulo: string; texto: string }

const num = (v: unknown) => Number(v ?? 0);
const dec = (v: unknown) => num(v).toLocaleString('pt-BR');

/** "61 × 40 × 36 cm" — ou null quando falta alguma das três medidas. */
export function medidasEmTexto(e: EmbalagemDaPolitica): string | null {
  const [c, l, a] = [num(e.comprimento), num(e.largura), num(e.altura)];
  return c > 0 && l > 0 && a > 0 ? `${dec(c)} × ${dec(l)} × ${dec(a)} cm` : null;
}

/** "Caixa Master (caixa) — 61 × 40 × 36 cm · 0,7 kg vazia" */
export function embalagemEmTexto(e: EmbalagemDaPolitica): string {
  return `${e.nome} (${e.tipo}) — ${medidasEmTexto(e) ?? 'sem medidas cadastradas'} · ${dec(e.pesoVazio)} kg vazia`;
}

export function regrasDaPolitica(embalagens: EmbalagemDaPolitica[], limites: { caixa: number; fardo: number }): RegraPolitica[] {
  const lista = embalagens.length ? embalagens.map(embalagemEmTexto).join('; ') : 'nenhuma embalagem cadastrada';
  return [
    { titulo: 'Embalagem-padrão', texto: `Toda mercadoria sai em embalagem cadastrada: ${lista}. Volume fora desse padrão não é expedido.` },
    { titulo: 'Cadastro do produto', texto: 'Todo produto informa o peso da peça (ou o peso por tamanho), a embalagem em que vai — caixa e/ou fardo — e quantas peças cabem em cada volume. Produto novo não é salvo sem isso.' },
    { titulo: 'Orçamento e pedido', texto: 'Todo orçamento e todo pedido trazem o plano de embalagem — volumes, medidas, peso bruto e cubagem — na tela e no PDF que vai ao cliente.' },
    { titulo: 'Cotação de frete', texto: 'Só sai com o plano completo (não se cota com peso faltando) e vai às transportadoras homologadas pelo canal do pedido, por e-mail ou WhatsApp.' },
    { titulo: 'Conferência', texto: `Cada volume montado na expedição é caixa ou fardo do padrão, e toda peça é bipada. O sistema trava o volume no limite de ${limites.caixa} peças por caixa e ${limites.fardo} por fardo, e não deixa conferir mais do que o pedido pede.` },
  ];
}

/** O que fazer quando o cadastro não deixa calcular (vai no rodapé das regras). */
export const QUANDO_FALTAR_CADASTRO =
  'Produto sem peso ou sem embalagem no cadastro: não se estima peso nem se improvisa embalagem. Avise o responsável pelo cadastro para completar a ficha do produto (aba Embalagem).';
