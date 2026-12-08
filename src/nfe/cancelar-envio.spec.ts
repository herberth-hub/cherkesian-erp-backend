import { decidirCancelamentoDeEnvio } from './cancelar-envio';

describe('cancelar envio de NF-e — só desfaz o que comprovadamente não vale', () => {
  it('rejeitada pela SEFAZ: desfaz e devolve o número (caso real: NF 2/000012, IE do destinatário)', () => {
    const d = decidirCancelamentoDeEnvio([
      { http: 200, status: 'erro_autorizacao', motivo: 'Rejeição: IE do destinatário não informada' },
    ]);
    expect(d.situacao).toBe('rejeitada');
    expect(d.podeDesfazer).toBe(true);
    expect(d.numeroLivre).toBe(true);
    expect(d.motivo).toContain('IE do destinatário');
  });

  it('JÁ AUTORIZADA: não desfaz — apagar deixaria nota válida na SEFAZ sem registro no ERP', () => {
    const d = decidirCancelamentoDeEnvio([{ http: 200, status: 'autorizado', motivo: 'Autorizado o uso da NF-e' }]);
    expect(d.situacao).toBe('autorizada');
    expect(d.podeDesfazer).toBe(false);
    expect(d.numeroLivre).toBe(false);
  });

  it('na fila da SEFAZ: não desfaz — pode autorizar no segundo seguinte', () => {
    const d = decidirCancelamentoDeEnvio([{ http: 200, status: 'processando_autorizacao' }]);
    expect(d.situacao).toBe('processando');
    expect(d.podeDesfazer).toBe(false);
  });

  it('denegada: número consumido, não desfaz nem devolve o número', () => {
    const d = decidirCancelamentoDeEnvio([{ http: 200, status: 'denegado', motivo: 'Uso denegado' }]);
    expect(d.situacao).toBe('denegada');
    expect(d.podeDesfazer).toBe(false);
    expect(d.numeroLivre).toBe(false);
  });

  it('provedor não conhece a referência: a nota nunca saiu — desfaz e devolve o número', () => {
    const d = decidirCancelamentoDeEnvio([{ http: 404, status: '', codigo: 'nao_encontrado' }]);
    expect(d.situacao).toBe('nao_enviada');
    expect(d.podeDesfazer).toBe(true);
    expect(d.numeroLivre).toBe(true);
  });

  it('a nota existe no OUTRO ambiente: vale a resposta de quem a conhece, não o 404 do primeiro', () => {
    const d = decidirCancelamentoDeEnvio([
      { http: 404, status: '', codigo: 'nao_encontrado' },
      { http: 200, status: 'autorizado' },
    ]);
    expect(d.situacao).toBe('autorizada');
    expect(d.podeDesfazer).toBe(false);
  });

  it('rejeitada num ambiente e token inválido no outro: vale a rejeição', () => {
    const d = decidirCancelamentoDeEnvio([
      { http: 200, status: 'erro_autorizacao', motivo: 'Rejeição: IE do destinatário não informada' },
      { http: 401, status: '', codigo: 'permissao_negada' },
    ]);
    expect(d.podeDesfazer).toBe(true);
  });

  it('só token inválido (401): não prova que a nota não existe — não mexe', () => {
    const d = decidirCancelamentoDeEnvio([
      { http: 401, status: '', codigo: 'permissao_negada', motivo: 'Access token inválido' },
      { http: 401, status: '', codigo: 'permissao_negada', motivo: 'Access token inválido' },
    ]);
    expect(d.situacao).toBe('indefinida');
    expect(d.podeDesfazer).toBe(false);
  });

  it('sem resposta (rede caiu): não mexe', () => {
    const d = decidirCancelamentoDeEnvio([{ http: 0, status: '', motivo: 'Erro ao consultar: fetch failed' }]);
    expect(d.situacao).toBe('indefinida');
    expect(d.podeDesfazer).toBe(false);
    expect(d.motivo).toContain('fetch failed');
  });

  it('status que o sistema não conhece: não adivinha', () => {
    const d = decidirCancelamentoDeEnvio([{ http: 200, status: 'em_contingencia' }]);
    expect(d.situacao).toBe('indefinida');
    expect(d.podeDesfazer).toBe(false);
  });

  it('nenhuma resposta: não mexe', () => {
    expect(decidirCancelamentoDeEnvio([]).podeDesfazer).toBe(false);
  });
});
