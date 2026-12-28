import { simbolosConservacao } from './conservacao-svg';

/** O que a página pública de rastreio mostra. Nada de fornecedor, custo ou cliente. */
export type DadosRastreio = {
  fabricante: { nome: string; cnpj?: string | null; telefone?: string | null };
  op: string;
  tamanho: string;
  cor?: string | null;
  produto?: { codigo?: string | null; descricao?: string | null; composicao?: string | null } | null;
  foto?: string | null;
  conservacao?: string | null;
  /** Já sem fornecedor: "NF 139104 · LOTE 4521". */
  lotes: string[];
  fabricadaEm?: Date | null;
};

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

function cnpjFmt(c?: string | null): string {
  const d = String(c ?? '').replace(/\D/g, '');
  return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : String(c ?? '');
}

function mesAno(d?: Date | null): string {
  if (!d) return '';
  const meses = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const x = new Date(d.getTime() - 3 * 3600e3); // horário de Brasília
  return `${meses[x.getUTCMonth()]} de ${x.getUTCFullYear()}`;
}

/** A página que o QR da etiqueta abre no celular — pensada para tela de celular e para imprimir em A4. */
export function paginaRastreio(d: DadosRastreio): string {
  const simb = simbolosConservacao(d.conservacao);
  const linha = (rotulo: string, valor: string) =>
    valor ? `<div class="l"><span>${esc(rotulo)}</span><b>${esc(valor)}</b></div>` : '';
  const nomeProduto = d.produto?.descricao || 'Peça';
  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Rastreio ${esc(d.op)} · ${esc(d.fabricante.nome)}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f1ea;font-family:Arial,Helvetica,sans-serif;color:#1a1a1a}
.w{max-width:560px;margin:0 auto;background:#fff;min-height:100vh}
header{background:#0d0d0d;color:#fff;padding:18px 20px 14px;border-bottom:3px solid #b8932e}
header .g{color:#b8932e;font-size:10px;letter-spacing:3px;font-weight:700}
header .n{font-size:20px;font-weight:700;margin-top:2px}
header .s{font-size:12px;color:#bbb;margin-top:4px}
.ok{display:flex;align-items:center;gap:8px;margin:16px 20px 0;padding:10px 12px;border-radius:8px;background:#eef7f0;color:#1e6b3a;font-size:13px;font-weight:700}
.foto{margin:16px 20px 0;border-radius:10px;overflow:hidden;background:#f7f5ef;text-align:center}
.foto img{max-width:100%;max-height:360px;display:block;margin:0 auto}
h1{font-size:20px;margin:16px 20px 2px}.cod{margin:0 20px;color:#777;font-size:12px}
.sec{margin:18px 20px 0}.sec h2{font-size:11px;letter-spacing:1.5px;color:#8a6d1f;margin:0 0 8px;text-transform:uppercase}
.l{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid #eee;font-size:14px}.l span{color:#666}.l b{text-align:right}
.cv{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px}
.ci{border:1px solid #ddd;border-radius:8px;padding:8px;text-align:center;font-size:11px;line-height:1.3;color:#333}
.ci .i{width:38px;height:44px;margin:0 auto 4px}
.bt{display:block;margin:22px 20px 0;padding:14px;border:0;border-radius:10px;background:#b8932e;color:#fff;font-size:15px;font-weight:700;width:calc(100% - 40px);cursor:pointer}
footer{margin-top:22px;padding:16px 20px 28px;font-size:11px;color:#888;border-top:1px solid #eee;line-height:1.5}
@media print{body{background:#fff}.bt{display:none}.w{max-width:none}header{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
</style></head><body><div class="w">
<header><div class="g">RASTREIO DA PEÇA</div><div class="n">${esc(d.fabricante.nome)}</div><div class="s">Uniformes profissionais · Fabricado no Brasil</div></header>
<div class="ok">✓ Peça original, rastreada até a ordem de produção</div>
${d.foto ? `<div class="foto"><img src="${esc(d.foto)}" alt="${esc(nomeProduto)}"></div>` : ''}
<h1>${esc(nomeProduto)}</h1>${d.produto?.codigo ? `<div class="cod">${esc(d.produto.codigo)}</div>` : ''}
<div class="sec"><h2>Identificação</h2>
${linha('Ordem de produção', d.op)}${linha('Tamanho', d.tamanho)}${linha('Cor', d.cor ?? '')}${linha('Fabricação', mesAno(d.fabricadaEm))}
</div>
${d.produto?.composicao ? `<div class="sec"><h2>Composição</h2>${linha('Tecido', String(d.produto.composicao).toUpperCase())}</div>` : ''}
${simb.length ? `<div class="sec"><h2>Cuidados com a peça</h2><div class="cv">${simb.map((s) => `<div class="ci"><div class="i">${s.svg}</div>${esc(s.texto)}</div>`).join('')}</div></div>` : ''}
<div class="sec"><h2>Origem da matéria-prima</h2>
${d.lotes.length ? d.lotes.map((l) => linha('Lote', l)).join('') : linha('Lote', 'não informado')}
</div>
<button class="bt" onclick="window.print()">Imprimir</button>
<footer><b>${esc(d.fabricante.nome)}</b>${d.fabricante.cnpj ? ` · CNPJ ${esc(cnpjFmt(d.fabricante.cnpj))}` : ''}${d.fabricante.telefone ? `<br>Atendimento: ${esc(d.fabricante.telefone)}` : ''}<br>Indústria brasileira</footer>
</div></body></html>`;
}

/** Link adulterado ou peça que não existe: página simples, sem dizer o que existe ou não. */
export function paginaNaoEncontrada(): string {
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Rastreio</title>
<style>body{font-family:Arial,sans-serif;background:#f4f1ea;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}div{background:#fff;padding:28px;border-radius:12px;max-width:360px;text-align:center;color:#333}</style></head>
<body><div><b>Rastreio não encontrado</b><p>Este código não corresponde a uma peça registrada. Confira se o QR da etiqueta está inteiro.</p></div></body></html>`;
}
