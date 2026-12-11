import { cifrar, decifrar, pareceTokenTelegram } from './cofre';

describe('cofre dos tokens', () => {
  beforeAll(() => { process.env.EQUIPE_COFRE_CHAVE = 'segredo-de-teste'; });
  afterAll(() => { delete process.env.EQUIPE_COFRE_CHAVE; });
  const TK = '7712345678:AAH3k9xQ_exemplo-de-token-de-robo-1234';

  it('cifra (sem o token legível) e decifra de volta', () => {
    const g = cifrar(TK);
    expect(g.startsWith('v1:')).toBe(true);
    expect(g).not.toContain('AAH3k9');
    expect(cifrar(TK)).not.toBe(g); // IV aleatório
    expect(decifrar(g)).toBe(TK);
  });

  it('com outro segredo do servidor não abre', () => {
    const g = cifrar(TK);
    process.env.EQUIPE_COFRE_CHAVE = 'outro';
    expect(() => decifrar(g)).toThrow();
    process.env.EQUIPE_COFRE_CHAVE = 'segredo-de-teste';
  });

  it('reconhece o formato do token do BotFather', () => {
    expect(pareceTokenTelegram(TK)).toBe(true);
    expect(pareceTokenTelegram('Use this token to access the HTTP API')).toBe(false);
    expect(pareceTokenTelegram('7712345678:curto')).toBe(false);
  });
});
