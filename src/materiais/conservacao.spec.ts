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
    expect(validarConservacao('30s;nao;baixa;110;X')).toMatch(/limpeza a seco/);
    expect(validarConservacao('30s;nao')).toMatch(/de 5 a 7 códigos/);
    expect(validarConservacao('30s;nao;baixa;110;P;;;')).toMatch(/de 5 a 7 códigos/);
  });

  it('o símbolo que a etiqueta não traz fica em branco, não é inventado', () => {
    expect(validarConservacao('30s;;;110;')).toBeNull();
    expect(lerConservacao('30s;;;110;')).toEqual({ lavar: '30s', alvejar: '', secar: '', passar: '110', limpeza: '', natural: '', umida: '' });
    expect(descreverConservacao('30s;;;110;')).toEqual(['Lavar a até 30 °C, processo suave', 'Passar a até 110 °C']);
  });

  it('lê a etiqueta de 7 símbolos da Malharia Brasil: varal à sombra e sem limpeza a úmido', () => {
    const v = '30;nao;nao;110;nao;varal-sombra;nao';
    expect(validarConservacao(v)).toBeNull();
    // na ordem em que os desenhos aparecem na etiqueta, não na ordem de gravação
    expect(descreverConservacao(v)).toEqual([
      'Lavar a até 30 °C', 'Não alvejar', 'Não secar em tambor', 'Secar em varal, à sombra',
      'Passar a até 110 °C', 'Não limpar a seco', 'Não limpar a úmido',
    ]);
    expect(validarConservacao('30;nao;nao;110;nao;na sombra;nao')).toMatch(/secagem natural/);
    expect(validarConservacao('30;nao;nao;110;W')).toMatch(/limpeza a seco/); // W é da posição "umida"
  });

  it('as duas posições novas são opcionais: o que já estava gravado com 5 continua igual', () => {
    expect(normalizarConservacao('30s;nao;baixa;110;P')).toBe('30s;nao;baixa;110;P');
    expect(normalizarConservacao('30s;nao;baixa;110;P;;')).toBe('30s;nao;baixa;110;P');
    expect(normalizarConservacao('30;nao;nao;110;nao;varal-sombra;')).toBe('30;nao;nao;110;nao;varal-sombra');
    expect(normalizarConservacao('30;nao;nao;110;nao;;nao')).toBe('30;nao;nao;110;nao;;nao');
  });

  it('vazio limpa o campo', () => {
    expect(validarConservacao('')).toBeNull();
    expect(normalizarConservacao('')).toBeNull();
    expect(normalizarConservacao(';;;;')).toBeNull();
    expect(normalizarConservacao(' 30s ; nao ; baixa ; 110 ; P ')).toBe('30s;nao;baixa;110;P');
  });
});
