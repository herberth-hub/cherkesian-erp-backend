import { corpoComAssinatura, destinatarios, nomeAnexo } from './email-saida';
import { PROIBIDAS_NO_EMAIL } from './email/regras';

describe('e-mail de saída da equipe', () => {
  it('separa os endereços válidos dos que não são e-mail, sem repetir', () => {
    expect(destinatarios('Sao.Vendas05@braspress.com.br; contato@vab.com.br, sao.vendas05@braspress.com.br maria')).toEqual({
      ok: ['sao.vendas05@braspress.com.br', 'contato@vab.com.br'],
      invalidos: ['maria'],
    });
    expect(destinatarios(['<a@b.com>', 'mailto:c@d.com.br'])).toEqual({ ok: ['a@b.com', 'c@d.com.br'], invalidos: [] });
    expect(destinatarios(undefined)).toEqual({ ok: [], invalidos: [] });
  });

  it('assina como assistente virtual, uma vez só', () => {
    const c = corpoComAssinatura('Olá Maria,\n\nsegue a cotação.', 'Ricardo', 'Gerente de operações — expedição');
    expect(c).toBe('Olá Maria,\n\nsegue a cotação.\n\n--\nRicardo · Gerente de operações\nAssistente virtual · HC Quality Corporate');
    expect(corpoComAssinatura(c, 'Ricardo', 'x')).toBe(c);
  });

  it('nome de anexo sem barra e sem repetir', () => {
    const usados = new Set<string>();
    expect(nomeAnexo('foto.jpg', usados)).toBe('foto.jpg');
    expect(nomeAnexo('foto.jpg', usados)).toBe('foto-2.jpg');
    expect(nomeAnexo('a/b:c.pdf', usados)).toBe('a_b_c.pdf');
  });

  it('e-mail que chega de fora nunca pode mandar e-mail', () => {
    expect(PROIBIDAS_NO_EMAIL).toContain('enviar_email');
  });
});
