import { criteriosCriticos, ehCritica, ehPedidoDeMarketplace, htmlDoConvite, identificarEntrega, resumir, textoDoConvite, validarResposta } from './posvenda.regras';

const d = (s: string) => new Date(s);

describe('identificarEntrega — quando o sistema considera que o cliente recebeu', () => {
  const AGORA = d('2026-12-08T12:00:00Z');

  it('canhoto anexado numa expedição despachada: entregue na data do canhoto', () => {
    const r = identificarEntrega({ conferenciaStatus: 'despachado', dataSaida: d('2026-12-07T10:00:00Z'), canhotoEm: d('2026-12-07T18:00:00Z') }, AGORA, 5);
    expect(r).toEqual({ entregueEm: d('2026-12-07T18:00:00Z'), origem: 'canhoto' });
  });

  it('sem canhoto: só depois de N dias da saída', () => {
    const exp = { conferenciaStatus: 'despachado', dataSaida: d('2026-12-05T12:00:00Z') };
    expect(identificarEntrega(exp, AGORA, 5)).toBeNull(); // saiu há 3 dias
    expect(identificarEntrega(exp, AGORA, 3)).toEqual({ entregueEm: d('2026-12-08T12:00:00Z'), origem: 'prazo' });
  });

  it('não despachada nunca é entrega — nem com canhoto anexado por engano', () => {
    expect(identificarEntrega({ conferenciaStatus: 'conferida', canhotoEm: d('2026-12-01T00:00:00Z'), dataSaida: null }, AGORA, 5)).toBeNull();
    expect(identificarEntrega({ conferenciaStatus: 'pendente', dataSaida: d('2026-11-01T00:00:00Z') }, AGORA, 5)).toBeNull();
  });

  it('despachada sem data de saída e sem canhoto: não dá para afirmar', () => {
    expect(identificarEntrega({ conferenciaStatus: 'despachado', dataSaida: null }, AGORA, 5)).toBeNull();
  });
});

describe('ehPedidoDeMarketplace', () => {
  it('reconhece os pedidos importados (o contato é pelo marketplace)', () => {
    expect(ehPedidoDeMarketplace('Importado do Mercado Livre · Pedido 2000020030740718 · Comprador X')).toBe(true);
    expect(ehPedidoDeMarketplace('Importado da Tray · Pedido 55')).toBe(true);
  });
  it('pedido comum não é marketplace', () => {
    expect(ehPedidoDeMarketplace('Entregar no almoxarifado')).toBe(false);
    expect(ehPedidoDeMarketplace(null)).toBe(false);
  });
});

describe('validarResposta', () => {
  const ok = { notaAtendimento: 5, notaQualidade: 4, notaPrazo: 3 };

  it('aceita as três notas obrigatórias e deixa o resto vazio', () => {
    const r = validarResposta(ok);
    expect(r).toEqual({ ok: true, dados: { ...ok, notaPedido: null, recomenda: null, comentario: null, respondeuNome: null } });
  });

  it('aceita número vindo como texto (formulário) e apara o comentário', () => {
    const r = validarResposta({ notaAtendimento: '5', notaQualidade: '4', notaPrazo: '1', notaPedido: '2', recomenda: '0', comentario: '  atrasou  ', respondeuNome: ' Ana ' });
    expect(r.ok && r.dados).toEqual({ notaAtendimento: 5, notaQualidade: 4, notaPrazo: 1, notaPedido: 2, recomenda: 0, comentario: 'atrasou', respondeuNome: 'Ana' });
  });

  it('recusa nota obrigatória ausente, dizendo qual', () => {
    expect(validarResposta({ notaAtendimento: 5, notaQualidade: 4 })).toEqual({ ok: false, erro: 'Falta a nota de "Prazo de entrega".' });
  });

  it('recusa nota fora da escala ou quebrada', () => {
    expect(validarResposta({ ...ok, notaQualidade: 6 }).ok).toBe(false);
    expect(validarResposta({ ...ok, notaAtendimento: 0 }).ok).toBe(false);
    expect(validarResposta({ ...ok, notaPrazo: 3.5 }).ok).toBe(false);
    expect(validarResposta({ ...ok, recomenda: 11 }).ok).toBe(false);
    expect(validarResposta({ ...ok, notaPedido: 'abc' }).ok).toBe(false);
  });

  it('corta comentário gigante em 2000 caracteres', () => {
    const r = validarResposta({ ...ok, comentario: 'x'.repeat(5000) });
    expect(r.ok && r.dados.comentario?.length).toBe(2000);
  });

  it('corpo vazio ou que não é objeto não quebra', () => {
    expect(validarResposta(null).ok).toBe(false);
    expect(validarResposta('oi').ok).toBe(false);
  });
});

describe('avaliação crítica', () => {
  it('nota 1 ou 2 em qualquer critério é crítica, e diz em quê', () => {
    expect(criteriosCriticos({ notaAtendimento: 5, notaQualidade: 2, notaPrazo: 1 })).toEqual(['Qualidade do produto', 'Prazo de entrega']);
  });
  it('recomendação até 6 é crítica mesmo com notas boas', () => {
    expect(ehCritica({ notaAtendimento: 5, notaQualidade: 5, notaPrazo: 5, recomenda: 6 })).toBe(true);
  });
  it('nota 3 e recomendação 7 não são críticas', () => {
    expect(ehCritica({ notaAtendimento: 3, notaQualidade: 3, notaPrazo: 3, recomenda: 7 })).toBe(false);
  });
});

describe('resumir — indicadores da tela', () => {
  it('médias, NPS, taxa de resposta e críticas sem retorno', () => {
    const r = resumir([
      { status: 'respondida', notaAtendimento: 5, notaQualidade: 5, notaPrazo: 4, notaPedido: 5, recomenda: 10 },
      { status: 'respondida', notaAtendimento: 4, notaQualidade: 3, notaPrazo: 2, notaPedido: null, recomenda: 5 },
      { status: 'respondida', notaAtendimento: 3, notaQualidade: 4, notaPrazo: 3, recomenda: 8, tratadaEm: null },
      { status: 'enviada' },
      { status: 'pendente' },
      { status: 'sem_contato' },
    ]);
    expect(r.enviadas).toBe(4);
    expect(r.respondidas).toBe(3);
    expect(r.taxaResposta).toBe(75);
    expect(r.medias.notaAtendimento).toBe(4);
    expect(r.medias.notaPrazo).toBe(3);
    expect(r.medias.notaPedido).toBe(5);
    expect(r.promotores).toBe(1);
    expect(r.neutros).toBe(1);
    expect(r.detratores).toBe(1);
    expect(r.nps).toBe(0);
    expect(r.criticas).toBe(1);
    expect(r.criticasSemRetorno).toBe(1);
  });

  it('crítica com retorno registrado sai da fila', () => {
    const r = resumir([{ status: 'respondida', notaAtendimento: 1, notaQualidade: 5, notaPrazo: 5, tratadaEm: new Date() }]);
    expect(r.criticas).toBe(1);
    expect(r.criticasSemRetorno).toBe(0);
  });

  it('sem respostas não inventa média nem NPS', () => {
    const r = resumir([{ status: 'pendente' }]);
    expect(r.mediaGeral).toBeNull();
    expect(r.nps).toBeNull();
    expect(r.taxaResposta).toBeNull();
  });
});

describe('textoDoConvite', () => {
  it('usa o primeiro nome do contato, o número do pedido e o link', () => {
    const t = textoDoConvite({ contato: 'Nicolas Oscar', empresa: 'HC QUALITY', pedido: 'PV246', link: 'https://x/pesquisa.html?t=abc' });
    expect(t.assunto).toBe('Como foi o pedido PV246? — HC QUALITY');
    expect(t.texto).toContain('Olá, Nicolas.');
    expect(t.texto).toContain('o pedido PV246 foi entregue');
    expect(t.texto).toContain('https://x/pesquisa.html?t=abc');
  });
  it('sem contato e sem pedido continua legível', () => {
    const t = textoDoConvite({ empresa: 'HC QUALITY', link: 'L' });
    expect(t.texto.startsWith('Olá.')).toBe(true);
    expect(t.assunto).toBe('Como foi a sua entrega? — HC QUALITY');
  });
});

describe('resumir — funil de engajamento e onde melhorar', () => {
  const ontem = new Date('2026-12-30T12:00:00Z');
  const r = resumir([
    { status: 'enviada' },                                   // não abriu
    { status: 'enviada', abertoEm: ontem },                   // só abriu o e-mail
    { status: 'enviada', visitadaEm: ontem },                 // abriu a pesquisa (pixel bloqueado) e não respondeu
    { status: 'respondida', notaAtendimento: 5, notaQualidade: 4, notaPrazo: 2, notaPedido: 5, recomenda: 9 },
    { status: 'respondida', notaAtendimento: 5, notaQualidade: 5, notaPrazo: 3, notaPedido: null, recomenda: 10 },
    { status: 'pendente', abertoEm: ontem },                  // ainda não enviada: fora do funil
  ]);
  it('conta aberturas: pixel, visita ou resposta (quem respondeu leu)', () => {
    expect(r.enviadas).toBe(5);
    expect(r.abertas).toBe(4);
    expect(r.visitadas).toBe(3);
    expect(r.respondidas).toBe(2);
    expect(r.taxaAbertura).toBe(80);
    expect(r.taxaResposta).toBe(40);
  });
  it('distribuição das notas e critério mais fraco', () => {
    expect(r.distribuicao.notaPrazo).toEqual([0, 1, 1, 0, 0]);
    expect(r.distribuicao.notaPedido).toEqual([0, 0, 0, 0, 1]);
    expect(r.pontoFraco).toBe('notaPrazo');
  });
  it('índice de satisfação em % (1 = 0%, 5 = 100%)', () => {
    // notas: 5,4,2,5,5,5,3 → média 4,14 → (4,14-1)/4 = 78,6%
    expect(r.satisfacaoPct).toBe(79);
    expect(resumir([{ status: 'pendente' }]).satisfacaoPct).toBeNull();
    expect(resumir([{ status: 'pendente' }]).pontoFraco).toBeNull();
  });
});

describe('htmlDoConvite', () => {
  it('leva o botão com o link, o pixel e escapa o que vem do cadastro', () => {
    const h = htmlDoConvite({ contato: 'Ana <b>Maria</b>', empresa: 'HC & Cia', pedido: 'PV284', link: 'https://x/pesquisa.html?t=abc', pixel: 'https://x/api/v1/pesquisa/abc/a.gif' });
    expect(h).toContain('href="https://x/pesquisa.html?t=abc"');
    expect(h).toContain('src="https://x/api/v1/pesquisa/abc/a.gif"');
    expect(h).toContain('HC &amp; Cia');
    expect(h).toContain('Olá, Ana');
    expect(h).not.toContain('<b>Maria');
  });
  it('sem pixel não tem imagem', () => {
    expect(htmlDoConvite({ empresa: 'HC', link: 'https://x' })).not.toContain('<img');
  });
});
