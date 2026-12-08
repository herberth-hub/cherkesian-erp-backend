/**
 * COMISSÃO: QUEM RECEBE NÃO LANÇA, NÃO PAGA E NÃO APAGA.
 *
 * O perfil `vendedor` tem a área `comissoes` para consultar as dele. Como a
 * área era a única trava, as quatro rotas de escrita respondiam igual: ele
 * marcava a própria comissão como paga, mudava o percentual e — pelo id —
 * mexia nas dos colegas. Decisão de 08/12/2026: para o vendedor é só consulta.
 *
 * O teste é no CONTROLLER de propósito: é ali que a requisição chega, e a
 * trava tem que estar na API, não no botão escondido da tela.
 */
import { ForbiddenException } from '@nestjs/common';
import { FinanceiroController } from './financeiro.controller';
import { AuthUser } from '../auth/auth.types';

const SABRINA = { sub: 15, nome: 'Sabrina Campos', usuario: 'sabrina', acesso: 'vendedor', empresaId: 1 } as AuthUser;
const COMERCIAL = { sub: 7, nome: 'Marcello', usuario: 'marcello', acesso: 'comercial', empresaId: 1 } as AuthUser;
const FINANCEIRO = { sub: 8, nome: 'Bruna', usuario: 'bruna', acesso: 'financeiro', empresaId: 1 } as AuthUser;

function controller() {
  const chamadas: string[] = [];
  const reg = (nome: string) => (...args: unknown[]) => { chamadas.push(nome); return Promise.resolve({ nome, args }); };
  const financeiro = {
    listarComissoes: (...args: unknown[]) => { chamadas.push('listar'); return Promise.resolve(args); },
    criarComissao: reg('criar'), pagarComissao: reg('pagar'), editarComissao: reg('editar'), excluirComissao: reg('excluir'),
  };
  const ctl = new FinanceiroController({} as never, {} as never, {} as never, financeiro as never);
  return { ctl, chamadas };
}

describe('comissões × perfil vendedor', () => {
  it('não lança, não marca como paga, não edita e não exclui — e o serviço nem é chamado', () => {
    const { ctl, chamadas } = controller();
    expect(() => ctl.criarComissao({ pedidoId: 1, vendedor: 'Sabrina Campos', valorVenda: 1000, percentual: 0.5 } as never, SABRINA)).toThrow(ForbiddenException);
    expect(() => ctl.pagarComissao(3, SABRINA)).toThrow(ForbiddenException);
    expect(() => ctl.editarComissao(3, { percentual: 0.5 } as never, SABRINA)).toThrow(ForbiddenException);
    expect(() => ctl.excluirComissao(3, SABRINA)).toThrow(ForbiddenException);
    expect(chamadas).toEqual([]);
  });

  it('continua CONSULTANDO — e só as dele (a lista vai filtrada pelo nome)', async () => {
    const { ctl, chamadas } = controller();
    await expect(ctl.listarComissoes(SABRINA)).resolves.toEqual([1, 'Sabrina Campos']);
    expect(chamadas).toEqual(['listar']);
  });

  it('comercial e financeiro seguem lançando, pagando, editando e excluindo', async () => {
    for (const user of [COMERCIAL, FINANCEIRO]) {
      const { ctl, chamadas } = controller();
      await ctl.criarComissao({} as never, user);
      await ctl.pagarComissao(3, user);
      await ctl.editarComissao(3, {} as never, user);
      await ctl.excluirComissao(3, user);
      expect(chamadas).toEqual(['criar', 'pagar', 'editar', 'excluir']);
      // e veem a lista inteira (sem filtro de nome)
      await expect(ctl.listarComissoes(user)).resolves.toEqual([1, undefined]);
    }
  });
});
