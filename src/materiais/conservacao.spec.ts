import { descreverConservacao, lerConservacao, normalizarConservacao, validarConservacao } from './conservacao';

describe('símbolos de conservação do tecido', () => {
  it('lê a etiqueta padrão dos rolos da Adar', () => {
    expect(validarConservacao('30s;nao;baixa;110;P')).toBeNull();
    expect(descreverConservacao('30s;nao;baixa;110;P')).toEqual([
      'Lavar a até 30 °C, processo suave',
      'Não alvejar',
      'Secar em tambor, temperatura baixa',
      'Passar a até 110 °C',
      'Limpeza a seco (percloroetileno)',
    ]);
  });

  it('distingue os tecidos delicados: à mão, sem secadora, sem limpeza a seco', () => {
    expect(descreverConservacao('mao;nao;nao;110;Ps')).toEqual([
      'Lavar à mão', 'Não alvejar', 'Não secar em tambor', 'Passar a até 110 °C',
      'Limpeza a seco (percloroetileno), processo suave',
    ]);
    expect(descreverConservacao('mao;nao;nao;110;nao')[4]).toBe('Não limpar a seco');
  });

  it('recusa código que não é símbolo — não entra texto livre na etiqueta da peça', () => {
    expect(validarConservacao('40 graus;nao;baixa;110;P')).toMatch(/não é um símbolo de lavagem/);
    expect(validarConservacao('30s;nao;baixa;110;X')).toMatch(/limpeza profissional/);
    expect(validarConservacao('30s;nao')).toMatch(/são 5 códigos/);
  });

  it('o símbolo que a etiqueta não traz fica em branco, não é inventado', () => {
    expect(validarConservacao('30s;;;110;')).toBeNull();
    expect(lerConservacao('30s;;;110;')).toEqual({ lavar: '30s', alvejar: '', secar: '', passar: '110', limpeza: '' });
    expect(descreverConservacao('30s;;;110;')).toEqual(['Lavar a até 30 °C, processo suave', 'Passar a até 110 °C']);
  });

  it('vazio limpa o campo', () => {
    expect(validarConservacao('')).toBeNull();
    expect(normalizarConservacao('')).toBeNull();
    expect(normalizarConservacao(';;;;')).toBeNull();
    expect(normalizarConservacao(' 30s ; nao ; baixa ; 110 ; P ')).toBe('30s;nao;baixa;110;P');
  });
});
