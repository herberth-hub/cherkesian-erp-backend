import { Reflector } from '@nestjs/core';
import { AREAS_KEY } from '../common/decorators/acesso.decorator';
import { perfilPodeAcessar } from '../common/rbac/acesso.config';
import { ProdutosController } from './produtos.controller';

// A "Entrada de estoque" busca o produto em GET /produtos. O login da expedição
// (estoque + expedição) recebia 403 e a tela mostrava "Nada encontrado".
describe('GET /produtos — lista aberta ao estoque, sem custo', () => {
  const lista = [{ id: 1, codigo: 'PRD-CAM-0001', custo: 19.8, custoFaccao: 4.5, precoBase: 50 }];
  const service = { findAll: jest.fn().mockResolvedValue(lista) } as any;
  const ctrl = new ProdutosController(service);

  it('a expedição alcança a lista (área estoque)', () => {
    const areas = new Reflector().get(AREAS_KEY, ProdutosController.prototype.findAll) as string[];
    expect(areas).toContain('estoque');
    expect(areas.some((a) => perfilPodeAcessar('expedicao', a as any))).toBe(true);
  });

  it('o resto do controller continua fechado para a expedição', () => {
    const areas = new Reflector().get(AREAS_KEY, ProdutosController) as string[];
    expect(areas.some((a) => perfilPodeAcessar('expedicao', a as any))).toBe(false);
  });

  it('quem não é o dono recebe a lista sem custo', async () => {
    const r = await ctrl.findAll({ empresaId: 1, usuario: 'adriano', acesso: 'expedicao' } as any);
    expect(r[0]).toMatchObject({ codigo: 'PRD-CAM-0001', precoBase: 50, custo: null, custoFaccao: null });
  });

  it('o dono continua vendo o custo', async () => {
    const r = await ctrl.findAll({ empresaId: 1, usuario: 'admin', acesso: 'total' } as any);
    expect(r[0]).toMatchObject({ custo: 19.8, custoFaccao: 4.5 });
  });
});
