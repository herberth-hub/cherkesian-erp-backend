import { cortarTexto, semTextoQuebrado, textoValido } from './personas';

// 16/12/2026: o resumo das 17h30 tinha um emoji na posição 1000; o histórico cortava
// cada mensagem em 1000 caracteres e o pedido à IA virava JSON inválido (400) —
// todos os robôs passaram a responder "Tive um problema para falar com a IA" no grupo.
describe('texto com emoji partido não derruba o pedido à IA', () => {
  const temSolto = (s: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

  it('cortar no meio do emoji tira a metade solta', () => {
    const s = 'a'.repeat(999) + '👍 fim';
    expect(temSolto(s.slice(0, 1000))).toBe(true); // o bug
    const c = cortarTexto(s, 1000);
    expect(temSolto(c)).toBe(false);
    expect(c).toBe('a'.repeat(999));
    expect(cortarTexto(s, 1001)).toBe('a'.repeat(999) + '👍');
  });

  it('emoji inteiro e acento passam intactos', () => {
    expect(textoValido('Opa, Israel! 👋 ação')).toBe('Opa, Israel! 👋 ação');
  });

  it('limpa o pedido inteiro sem mudar a forma (system em blocos, mensagens, tool_result)', () => {
    const quebrado = 'x\uD83D';
    const pedido = {
      system: [{ type: 'text', text: quebrado, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: quebrado }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] }],
    };
    const limpo = semTextoQuebrado(pedido);
    expect(limpo).toEqual({
      system: [{ type: 'text', text: 'x', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] }],
    });
    expect(temSolto(JSON.stringify(limpo))).toBe(false);
  });
});
