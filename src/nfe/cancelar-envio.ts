/**
 * CANCELAR ENVIO de uma NF-e — a decisão, separada do serviço para ser testável.
 *
 * "Cancelar envio" NÃO é o cancelamento na SEFAZ (esse é para nota autorizada,
 * com justificativa e prazo legal). É desfazer uma nota que foi ENVIADA e não
 * virou documento fiscal: a SEFAZ recusou, ou ela nem chegou ao provedor.
 *
 * A emissão é assíncrona, então a nota "pendente" aqui dentro pode, lá fora:
 *  - já estar AUTORIZADA (vale como documento fiscal — apagar o registro local
 *    deixaria uma nota válida na SEFAZ sem controle nenhum no ERP);
 *  - estar na fila da SEFAZ (não existe como interromper; pode autorizar daqui
 *    a um segundo);
 *  - ter sido REJEITADA (não consumiu o número: dá para desfazer e reemitir);
 *  - nunca ter chegado ao provedor (idem).
 *
 * Por isso nunca se cancela o envio "no escuro": primeiro pergunta-se ao
 * provedor, e só se desfaz quando ele responde que a nota não vale. Sem
 * resposta clara, não se mexe em nada.
 */

/** Uma resposta do provedor à consulta da referência (um ambiente). */
export interface RespostaProvedor {
  /** HTTP da consulta; 0 quando nem houve resposta (rede/timeout). */
  http: number;
  /** `status` da Focus: autorizado, processando_autorizacao, erro_autorizacao, denegado, cancelado… */
  status: string;
  /** `codigo` de erro da Focus (ex.: nao_encontrado, permissao_negada). */
  codigo?: string;
  motivo?: string;
}

export type SituacaoEnvio =
  /** Recusada pela SEFAZ — número livre, pode desfazer. */
  | 'rejeitada'
  /** O provedor não conhece a referência — a nota nunca foi enviada de fato. */
  | 'nao_enviada'
  /** Vale como documento fiscal — só o cancelamento na SEFAZ desfaz. */
  | 'autorizada'
  /** Ainda na fila da SEFAZ — não há como interromper. */
  | 'processando'
  /** Uso denegado: o número fica consumido, não há o que cancelar. */
  | 'denegada'
  /** Já consta cancelada na SEFAZ. */
  | 'cancelada'
  /** Não deu para saber (rede, token, resposta estranha) — não mexe. */
  | 'indefinida';

export interface DecisaoEnvio {
  situacao: SituacaoEnvio;
  /** true = pode apagar o registro local e liberar a expedição. */
  podeDesfazer: boolean;
  /** true = o número não foi consumido na SEFAZ e pode voltar para a fila. */
  numeroLivre: boolean;
  motivo: string;
}

const POR_STATUS: Record<string, SituacaoEnvio> = {
  autorizado: 'autorizada',
  processando_autorizacao: 'processando',
  erro_autorizacao: 'rejeitada',
  denegado: 'denegada',
  cancelado: 'cancelada',
};

/**
 * Decide o que fazer a partir das respostas do provedor (uma por ambiente
 * consultado, na ordem em que foram tentados).
 */
export function decidirCancelamentoDeEnvio(respostas: RespostaProvedor[]): DecisaoEnvio {
  // Quem respondeu com um status conhecido manda — a nota existe naquele ambiente.
  const comStatus = respostas.find((r) => r.status && POR_STATUS[r.status]);
  if (comStatus) {
    const situacao = POR_STATUS[comStatus.status];
    return {
      situacao,
      podeDesfazer: situacao === 'rejeitada',
      numeroLivre: situacao === 'rejeitada',
      motivo: comStatus.motivo || comStatus.status,
    };
  }
  // Status que não conhecemos: melhor não adivinhar.
  const estranho = respostas.find((r) => r.status);
  if (estranho) {
    return { situacao: 'indefinida', podeDesfazer: false, numeroLivre: false, motivo: `Situação não reconhecida no provedor: "${estranho.status}".` };
  }
  // Ninguém conhece a referência E pelo menos um ambiente respondeu "não existe"
  // autenticado (404). Um 401/403 sozinho não prova nada: é só token errado.
  const naoExiste = respostas.find((r) => r.http === 404 || r.codigo === 'nao_encontrado');
  if (naoExiste) {
    return { situacao: 'nao_enviada', podeDesfazer: true, numeroLivre: true, motivo: 'A nota não chegou ao provedor (referência inexistente).' };
  }
  const ultimo = respostas[respostas.length - 1];
  return {
    situacao: 'indefinida',
    podeDesfazer: false,
    numeroLivre: false,
    motivo: ultimo?.motivo || 'O provedor não respondeu à consulta.',
  };
}
