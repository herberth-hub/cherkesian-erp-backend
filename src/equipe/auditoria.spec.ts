import { PedidoAuditado, auditarPedido, contar, ordenar } from './auditoria';
import { COLEGAS, personaChamada, rotinasDaVez } from './personas';

const HOJE = new Date('2026-12-15T15:00:00Z');
const d = (s: string) => new Date(s + 'T12:00:00Z');
const base = (over: Partial<PedidoAuditado> = {}): PedidoAuditado => ({
  numero: 'PV900', etapa: 'producao', clienteNome: 'CLIENTE TESTE', prazoEntrega: d('2026-12-30'),
  ordemCompraCliente: 'OC-1', temArquivoOc: false, ops: [], expedicoes: [], notas: [], anomalias: [], ...over,
});
const op = (over = {}) => ({ numero: 'OP-1', status: 'em_producao', piloto: false, pilotoLiberado: false, entregaPrev: null, quantidadeConcluida: 0, baixaSemEtiqueta: false, baixaMotivo: null, etiquetas: [], ...over });
const exp = (over = {}) => ({ id: 1, numero: 'EXP-1', conferenciaStatus: 'despachado', pecas: 10, pecasConferidas: 10, conferidoPor: 'adriano', dataSaida: d('2026-12-14'), nf: '2900', motivoAvulsa: null, canhotoImg: false, rastreio: false, transportadora: 'BRASPRESS', ...over });
const regras = (p: PedidoAuditado) => auditarPedido(p, HOJE).map((a) => a.regra);

describe('auditoria do pedido — regras fixas (a IA só explica)', () => {
  it('pedido em dia, com tudo registrado: nenhum achado', () => {
    expect(auditarPedido(base(), HOJE)).toEqual([]);
  });
  it('orçamento e cancelado não são auditados', () => {
    expect(regras(base({ etapa: 'orcamento', prazoEntrega: null }))).toEqual([]);
    expect(regras(base({ etapa: 'cancelado', prazoEntrega: d('2026-01-01') }))).toEqual([]);
  });
  it('G1: sem prazo e sem OC do cliente', () => {
    expect(regras(base({ prazoEntrega: null, ordemCompraCliente: null }))).toEqual(['G1-SEM-PRAZO', 'G1-SEM-OC']);
  });
  it('prazo vencido: alerta até 15 dias, crítico depois', () => {
    expect(auditarPedido(base({ prazoEntrega: d('2026-12-10') }), HOJE)[0]).toMatchObject({ regra: 'PRAZO-VENCIDO', severidade: 'alerta' });
    expect(auditarPedido(base({ prazoEntrega: d('2026-11-20') }), HOJE)[0]).toMatchObject({ regra: 'PRAZO-VENCIDO', severidade: 'critico' });
    expect(regras(base({ etapa: 'concluido', prazoEntrega: d('2026-11-20') }))).toEqual([]);
  });
  it('G2: produção começou sem a piloto liberada é crítico', () => {
    const a = auditarPedido(base({ ops: [op({ piloto: true, pilotoLiberado: false, status: 'em_corte' })] }), HOJE);
    expect(a[0]).toMatchObject({ regra: 'G2-PRODUZIU-SEM-PILOTO', severidade: 'critico', gate: 'G2' });
    expect(regras(base({ ops: [op({ piloto: true, pilotoLiberado: false, status: 'a_iniciar' })] }))).toEqual([]);
  });
  it('G6: baixa sem etiqueta e etiqueta faltando na OP concluída', () => {
    expect(regras(base({ ops: [op({ baixaSemEtiqueta: true })] }))).toEqual(['G6-BAIXA-SEM-ETIQUETA']);
    expect(regras(base({ ops: [op({ status: 'concluido', etiquetas: [{ devidas: 10, impressas: 6 }] })] }))).toEqual(['G6-ETIQUETA-FALTANDO']);
    expect(regras(base({ ops: [op({ status: 'concluido', etiquetas: [{ devidas: 10, impressas: 10 }] })] }))).toEqual([]);
  });
  it('OP cancelada não conta', () => {
    expect(regras(base({ ops: [op({ status: 'cancelado', baixaSemEtiqueta: true, entregaPrev: d('2026-01-01') })] }))).toEqual([]);
  });
  it('G7: saída sem conferência, sem NF e sem comprovante', () => {
    expect(regras(base({ expedicoes: [exp({ conferidoPor: null })] }))).toEqual(['G7-SEM-CONFERENCIA']);
    expect(regras(base({ expedicoes: [exp({ pecasConferidas: 7 })] }))).toEqual(['G7-CONFERENCIA-INCOMPLETA']);
    expect(regras(base({ expedicoes: [exp({ nf: null })] }))).toEqual(['G7-SAIU-SEM-NF']);
    expect(regras(base({ expedicoes: [exp({ nf: null })], notas: [{ numero: '2901', expedicaoId: 1, status: 'autorizada', tipo: 'venda', emitidaEm: d('2026-12-14'), motivo: null }] }))).toEqual([]);
    expect(regras(base({ expedicoes: [exp({ dataSaida: d('2026-11-20') })] }))).toEqual(['G7-SEM-COMPROVANTE']);
    expect(regras(base({ expedicoes: [exp({ dataSaida: d('2026-11-20'), canhotoImg: true })] }))).toEqual([]);
    expect(regras(base({ expedicoes: [exp({ conferenciaStatus: 'conferindo', conferidoPor: null, nf: null })] }))).toEqual([]);
  });
  it('NF rejeitada só vira achado se não houver autorizada no lugar', () => {
    const rej = { numero: '2907', expedicaoId: 1, status: 'rejeitada', tipo: 'venda', emitidaEm: d('2026-12-14'), motivo: 'Rejeição 539' };
    expect(regras(base({ notas: [rej] }))).toEqual(['NF-REJEITADA']);
    expect(regras(base({ notas: [rej, { ...rej, numero: '2908', status: 'autorizada' }] }))).toEqual([]);
    expect(regras(base({ notas: [{ ...rej, tipo: 'remessa' }] }))).toEqual([]);
  });
  it('G8: anomalia aberta; alta ou vencida é crítica; resolvida some', () => {
    const an = { numero: 'ANO-1', titulo: 'Peça manchada', gravidade: 'media', status: 'analise', prazo: null };
    expect(auditarPedido(base({ anomalias: [an] }), HOJE)[0]).toMatchObject({ regra: 'G8-ANOMALIA-ABERTA', severidade: 'alerta' });
    expect(auditarPedido(base({ anomalias: [{ ...an, gravidade: 'alta' }] }), HOJE)[0].severidade).toBe('critico');
    expect(auditarPedido(base({ anomalias: [{ ...an, prazo: d('2026-12-01') }] }), HOJE)[0].severidade).toBe('critico');
    expect(regras(base({ anomalias: [{ ...an, status: 'resolvida' }] }))).toEqual([]);
  });
  it('ordena críticos primeiro e conta por severidade', () => {
    const a = auditarPedido(base({ ordemCompraCliente: null, prazoEntrega: d('2026-11-01'), expedicoes: [exp({ nf: null })] }), HOJE);
    expect(ordenar(a).map((x) => x.severidade)).toEqual(['critico', 'alerta', 'info']);
    expect(contar(a)).toEqual({ critico: 1, alerta: 1, info: 1 });
  });
});

describe('Helena na equipe', () => {
  it('é chamada pelo nome ou por "auditora"; "qualidade" em conversa comum não chama', () => {
    expect(personaChamada('Helena, audita o PV116')).toBe('qualidade');
    expect(personaChamada('auditora, como estão os pedidos?')).toBe('qualidade');
    expect(personaChamada('esse tecido tem boa qualidade')).toBeNull();
  });
  it('o Diretor pode delegar a ela; a rotina dela roda às 16h em dia útil', () => {
    expect(COLEGAS).toContain('qualidade');
    expect(COLEGAS).not.toContain('diretor');
    expect(rotinasDaVez(new Date('2026-12-15T19:05:00Z')).map((r) => r.chave)).toEqual(['qualidade-auditoria']); // ter 16:05
    expect(rotinasDaVez(new Date('2026-12-22T19:05:00Z'))).toEqual([]); // coletivas
  });
});
