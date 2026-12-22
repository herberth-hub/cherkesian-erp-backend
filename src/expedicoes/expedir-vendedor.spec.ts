/**
 * "EXPEDIR" NÃO É DO VENDEDOR.
 *
 * As rotas que geram expedição a partir do pedido aceitam a área `vendas`,
 * porque o comercial expede pelo botão do pedido. O perfil `vendedor` tem a
 * mesma área — então também gerava expedição (total ou parcial) de qualquer
 * pedido, reservando estoque e mudando a etapa. Decisão de 08/12/2026: o
 * vendedor não expede, nem pedido da carteira dele.
 */
import { ForbiddenException } from '@nestjs/common';
import { ExpedicoesController } from './expedicoes.controller';
import { AuthUser } from '../auth/auth.types';

const SABRINA = { sub: 15, nome: 'Sabrina Campos', usuario: 'sabrina', acesso: 'vendedor', empresaId: 1 } as AuthUser;
const COMERCIAL = { sub: 7, nome: 'Marcello', usuario: 'marcello', acesso: 'comercial', empresaId: 1 } as AuthUser;
const EXPEDICAO = { sub: 9, nome: 'Israel', usuario: 'israel', acesso: 'expedicao', empresaId: 1 } as AuthUser;

function controller() {
  const chamadas: string[] = [];
  const svc = {
    criarDoPedido: () => { chamadas.push('total'); return Promise.resolve({ numero: 'EXP-1' }); },
    criarParcial: () => { chamadas.push('parcial'); return Promise.resolve({ numero: 'EXP-2' }); },
  };
  return { ctl: new ExpedicoesController(svc as never), chamadas };
}

describe('gerar expedição pelo pedido', () => {
  const REQ = { ip: '127.0.0.1' } as never;

  it('vendedor: 403 na total e na parcial, sem tocar no serviço', () => {
    const { ctl, chamadas } = controller();
    expect(() => ctl.criarDoPedido(50, undefined, SABRINA, REQ)).toThrow(ForbiddenException);
    expect(() => ctl.criarParcial(50, { itens: [{ pedidoItemId: 1, quantidade: 1 }] }, SABRINA, REQ)).toThrow(ForbiddenException);
    expect(chamadas).toEqual([]);
  });

  it('comercial e expedição continuam gerando', async () => {
    for (const user of [COMERCIAL, EXPEDICAO]) {
      const { ctl, chamadas } = controller();
      await ctl.criarDoPedido(50, undefined, user, REQ);
      await ctl.criarParcial(50, { itens: [] }, user, REQ);
      expect(chamadas).toEqual(['total', 'parcial']);
    }
  });
});
