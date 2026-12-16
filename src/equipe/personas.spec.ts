import { partirMensagem, personaChamada, rotinasDaVez, textoTelegram } from './personas';

describe('equipe virtual — quem responde e quando', () => {
  it('chama o agente pelo nome, sem acento e sem caixa', () => {
    expect(personaChamada('Paty, como está a expedição do PV116?')).toBe('pcp');
    expect(personaChamada('julia manda o status pro cliente')).toBe('atendente');
    expect(personaChamada('Eduardo, qual o consumo da polo?')).toBe('engenharia');
    expect(personaChamada('Ricardo, resumo do dia')).toBe('diretor');
  });
  it('vale o primeiro nome citado; @usuario do robô também chama', () => {
    expect(personaChamada('Ricardo, pede pra Paty ver isso')).toBe('diretor');
    expect(personaChamada('@cherk_pcp_bot e aí?', { pcp: 'cherk_pcp_bot' })).toBe('pcp');
  });
  it('não confunde pedaço de palavra nem conversa comum', () => {
    expect(personaChamada('separei o pedido, pcpzinho')).toBeNull();
    expect(personaChamada('bom dia pessoal')).toBeNull();
  });
  it('limpa markdown e parte mensagem longa', () => {
    expect(textoTelegram('**PV116** pronto\n- 6 fardos\n## Fim')).toBe('PV116 pronto\n• 6 fardos\nFim');
    const longa = Array.from({ length: 300 }, (_, i) => `linha ${i} ${'x'.repeat(20)}`).join('\n');
    const partes = partirMensagem(longa);
    expect(partes.length).toBeGreaterThan(1);
    expect(partes.every((p) => p.length <= 4000)).toBe(true);
    expect(partes.join('\n')).toBe(longa);
  });
  it('rotinas: seg 8h35 em SP dispara a da manhã; sábado nada', () => {
    expect(rotinasDaVez(new Date('2026-12-14T11:35:00Z')).map((r) => r.chave)).toEqual(['pcp-manha']); // seg 08:35 BRT
    expect(rotinasDaVez(new Date('2026-12-14T20:40:00Z')).map((r) => r.chave)).toEqual(['diretor-resumo']); // 17:40
    expect(rotinasDaVez(new Date('2026-12-12T11:35:00Z'))).toEqual([]); // sábado
    expect(rotinasDaVez(new Date('2026-12-14T12:00:00Z')).map((r) => r.chave)).toEqual(['ecommerce-manha']); // 09:00: só a do Mercado Livre
    expect(rotinasDaVez(new Date('2026-12-12T12:05:00Z')).map((r) => r.chave)).toEqual(['ecommerce-manha']); // sábado 09:05: o ML vende no sábado
    expect(rotinasDaVez(new Date('2026-12-21T11:35:00Z'))).toEqual([]); // segunda nas férias coletivas
    expect(rotinasDaVez(new Date('2026-12-21T12:05:00Z')).map((r) => r.chave)).toEqual(['ecommerce-manha']); // coletivas: só o Mercado Livre segue
    expect(rotinasDaVez(new Date('2026-12-22T16:35:00Z')).map((r) => r.chave)).toEqual(['ecommerce-tarde']);
    expect(rotinasDaVez(new Date('2026-12-22T19:05:00Z'))).toEqual([]); // a auditoria continua parada
    expect(rotinasDaVez(new Date('2027-01-05T11:35:00Z')).map((r) => r.chave)).toEqual(['pcp-manha']); // volta 05/01
  });
});
