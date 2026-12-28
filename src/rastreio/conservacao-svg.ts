import { CONSERVACAO, Grupo, GRUPOS, ORDEM_EXIBICAO } from '../materiais/conservacao';

/**
 * Os símbolos de conservação (NBR NM ISO 3758) desenhados em SVG para a página
 * pública de rastreio. É o MESMO desenho de `conservaIcone` em public/index.html
 * (o da etiqueta impressa pelo navegador) — mudou lá, muda aqui.
 */
export function iconeConservacao(g: Grupo, c: string): string {
  if (!c) return '';
  const X = '<path d="M2 2L22 22M22 2L2 22" stroke-width="1.8"/>';
  const pts = (n: number, y: string) => {
    let h = '';
    for (let i = 0; i < n; i++) { const x = 12 + (i - (n - 1) / 2) * 4; h += `<circle cx="${x}" cy="${y}" r="1.15" fill="#000" stroke="none"/>`; }
    return h;
  };
  const barras = (n: number) => { let h = ''; for (let i = 0; i < n; i++) h += `<path d="M4 ${23.5 + i * 2.2}H20"/>`; return h; };
  const txt = (t: string, y: number, fs: number) =>
    `<text x="12" y="${y}" font-size="${fs}" font-family="Arial" font-weight="700" text-anchor="middle" fill="#000" stroke="none">${t}</text>`;
  let corpo = '';
  if (g === 'lavar') {
    corpo = '<path d="M2 7L4.6 20H19.4L22 7"/><path d="M2 7q2.5-3 5 0t5 0t5 0t5 0"/>';
    if (c === 'nao') corpo += X;
    else if (c === 'mao') corpo += '<path d="M9 17v-5.5M11 17v-6.5M13 17v-6M15 17v-4.5M8.5 17h7"/>';
    else { const m = /^(\d+)(s*)$/.exec(c); if (m) corpo += txt(m[1], 17.5, 7.5) + barras(m[2].length); }
  } else if (g === 'alvejar') {
    corpo = '<path d="M12 3L22 20H2Z"/>';
    if (c === 'oxi') corpo += '<path d="M9.5 18L13.5 10M12.5 18L16 12"/>';
    if (c === 'nao') corpo += X;
  } else if (g === 'secar') {
    corpo = '<rect x="3" y="3" width="18" height="18"/><circle cx="12" cy="12" r="6.5"/>';
    if (c === 'normal') corpo += pts(2, '12');
    if (c === 'baixa') corpo += pts(1, '12');
    if (c === 'nao') corpo += X;
  } else if (g === 'natural') {
    corpo = '<rect x="3" y="3" width="18" height="18"/>';
    const base = c.replace('-sombra', '');
    if (base === 'varal') corpo += '<path d="M12 6V18"/>';
    if (base === 'pingando') corpo += '<path d="M8 6V18M12 6V18M16 6V18"/>';
    if (base === 'horizontal') corpo += '<path d="M6 12H18"/>';
    if (/-sombra$/.test(c)) corpo += '<path d="M3 8L8 3M3 12L12 3"/>';
  } else if (g === 'passar') {
    corpo = '<path d="M2.5 19H21.5V15.5C21.5 11 18.5 8 14 8H8.5C6 8 4.6 10 3.8 12.5Z"/><path d="M8.5 8V5.5H18"/>';
    const n = ({ '110': 1, '150': 2, '200': 3 } as Record<string, number>)[c];
    if (n) corpo += pts(n, '14.8');
    if (c === 'nao') corpo += X;
  } else if (g === 'limpeza' || g === 'umida') {
    corpo = '<circle cx="12" cy="11" r="8.5"/>';
    if (c === 'nao') corpo += X;
    else { const m = /^([PFW])(s*)$/.exec(c); if (m) corpo += txt(m[1], 14.5, 10) + barras(m[2].length); }
  }
  if (!corpo) return '';
  return `<svg viewBox="0 0 24 28" width="100%" height="100%" fill="none" stroke="#000" stroke-width="1.4" stroke-linejoin="round">${corpo}</svg>`;
}

/** Símbolo + o que ele quer dizer, na ordem de leitura da etiqueta. Posição vazia = a etiqueta do rolo não traz. */
export function simbolosConservacao(codigos: string | null | undefined): Array<{ svg: string; texto: string }> {
  const p = String(codigos ?? '').split(';').map((x) => x.trim());
  const out: Array<{ svg: string; texto: string }> = [];
  for (const g of ORDEM_EXIBICAO) {
    const v = p[GRUPOS.indexOf(g)] ?? '';
    const svg = iconeConservacao(g, v);
    const texto = CONSERVACAO[g]?.[v];
    if (svg && texto) out.push({ svg, texto });
  }
  return out;
}
