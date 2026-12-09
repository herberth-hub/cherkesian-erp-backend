/**
 * Símbolos de conservação do tecido (ABNT NBR NM ISO 3758) — os desenhos que vêm na
 * etiqueta do rolo do fabricante: tina, triângulo, quadrado, ferro e círculo.
 *
 * Ficam na ficha do tecido (`Material.conservacao`) como CÓDIGOS separados por ';':
 *
 *     lavar ; alvejar ; secar ; passar ; limpeza [; natural ; umida]
 *
 *     ex.: "30s;nao;baixa;110;P"                    (etiqueta de 5 símbolos)
 *          "30;nao;nao;110;nao;varal-sombra;nao"    (etiqueta de 7 símbolos)
 *
 * As cinco primeiras posições são as de sempre. As duas últimas são opcionais e
 * entraram depois (por isso ficam no fim, e não na ordem do desenho): a secagem
 * NATURAL (varal, à sombra…) e a limpeza profissional A ÚMIDO, que alguns
 * fabricantes trazem além da limpeza a seco. Quem só tem cinco continua válido.
 *
 * Posição vazia = a etiqueta não traz aquele símbolo (não se inventa).
 *
 * Por que código e não texto livre: é isto que vai para a etiqueta costurada na peça.
 * Um "lavar a 40" digitado onde o tecido pede "à mão" estraga a roupa do cliente, e
 * código fechado é o que permite, depois, trocar o código pelo desenho na impressão.
 */

/** Ordem de GRAVAÇÃO (posição no texto). Só se acrescenta no fim — nunca reordenar. */
export const GRUPOS = ['lavar', 'alvejar', 'secar', 'passar', 'limpeza', 'natural', 'umida'] as const;
export type Grupo = (typeof GRUPOS)[number];
/** As cinco primeiras posições existem sempre; as demais só quando preenchidas. */
const MINIMO = 5;
/** Ordem de LEITURA, como os símbolos aparecem na etiqueta (norma). */
export const ORDEM_EXIBICAO: readonly Grupo[] = ['lavar', 'alvejar', 'secar', 'natural', 'passar', 'limpeza', 'umida'];

const lavagens: Record<string, string> = {};
for (const t of ['95', '70', '60', '50', '40', '30']) {
  lavagens[t] = `Lavar a até ${t} °C`;
  lavagens[`${t}s`] = `Lavar a até ${t} °C, processo suave`;
  lavagens[`${t}ss`] = `Lavar a até ${t} °C, processo muito suave`;
}

/** Vocabulário: código → o que o símbolo quer dizer. A ORDEM de cada grupo vai do mais permissivo ao mais restritivo. */
export const CONSERVACAO: Record<Grupo, Record<string, string>> = {
  lavar: { ...lavagens, mao: 'Lavar à mão', nao: 'Não lavar' },
  alvejar: { sim: 'Pode alvejar', oxi: 'Alvejar só com oxigênio (sem cloro)', nao: 'Não alvejar' },
  secar: {
    normal: 'Secar em tambor, temperatura normal',
    baixa: 'Secar em tambor, temperatura baixa',
    nao: 'Não secar em tambor',
  },
  passar: { '200': 'Passar a até 200 °C', '150': 'Passar a até 150 °C', '110': 'Passar a até 110 °C', nao: 'Não passar' },
  limpeza: {
    P: 'Limpeza a seco (percloroetileno)',
    Ps: 'Limpeza a seco (percloroetileno), processo suave',
    F: 'Limpeza a seco (hidrocarbonetos)',
    Fs: 'Limpeza a seco (hidrocarbonetos), processo suave',
    nao: 'Não limpar a seco',
  },
  natural: {
    varal: 'Secar em varal',
    'varal-sombra': 'Secar em varal, à sombra',
    pingando: 'Secar pingando, sem torcer',
    'pingando-sombra': 'Secar pingando, sem torcer, à sombra',
    horizontal: 'Secar na horizontal',
    'horizontal-sombra': 'Secar na horizontal, à sombra',
  },
  umida: {
    W: 'Limpeza profissional a úmido',
    Ws: 'Limpeza profissional a úmido, processo suave',
    Wss: 'Limpeza profissional a úmido, processo muito suave',
    nao: 'Não limpar a úmido',
  },
};

export const ROTULO_GRUPO: Record<Grupo, string> = {
  lavar: 'Lavagem',
  alvejar: 'Alvejamento',
  secar: 'Secagem em tambor',
  passar: 'Passadoria',
  limpeza: 'Limpeza a seco',
  natural: 'Secagem natural',
  umida: 'Limpeza a úmido',
};

/** Quebra "30s;nao;baixa;110;P" nos grupos (posição ausente = ''). */
export function lerConservacao(v: string | null | undefined): Record<Grupo, string> {
  const partes = String(v ?? '').split(';').map((p) => p.trim());
  const r = {} as Record<Grupo, string>;
  GRUPOS.forEach((g, i) => { r[g] = partes[i] ?? ''; });
  return r;
}

/** `null` se está certo; senão a mensagem para quem digitou. Vazio é válido (limpa o campo). */
export function validarConservacao(v: string | null | undefined): string | null {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const partes = s.split(';').map((p) => p.trim());
  if (partes.length < MINIMO || partes.length > GRUPOS.length) {
    return `Conservação: são de ${MINIMO} a ${GRUPOS.length} códigos separados por ";" (${GRUPOS.join(';')}) — vieram ${partes.length}.`;
  }
  for (let i = 0; i < partes.length; i++) {
    const g = GRUPOS[i];
    if (partes[i] && !(partes[i] in CONSERVACAO[g])) {
      return `Conservação: "${partes[i]}" não é um símbolo de ${ROTULO_GRUPO[g].toLowerCase()}. Aceitos: ${Object.keys(CONSERVACAO[g]).join(', ')}.`;
    }
  }
  return null;
}

/**
 * Forma gravada: sem espaços, cinco posições no mínimo e as opcionais só até a última
 * preenchida; `null` quando nenhuma está preenchida.
 */
export function normalizarConservacao(v: string | null | undefined): string | null {
  const c = lerConservacao(v);
  if (!GRUPOS.some((g) => c[g])) return null;
  const pos: string[] = GRUPOS.map((g) => c[g]);
  while (pos.length > MINIMO && !pos[pos.length - 1]) pos.pop();
  return pos.join(';');
}

/** Texto de cada símbolo preenchido, na ordem da etiqueta — para tela e etiqueta. */
export function descreverConservacao(v: string | null | undefined): string[] {
  const c = lerConservacao(v);
  return ORDEM_EXIBICAO.filter((g) => c[g] && CONSERVACAO[g][c[g]]).map((g) => CONSERVACAO[g][c[g]]);
}
