import { hashSegredo, motivoRecusa, novaChaveArmario, novoCodigoRetirada, statusVisivel } from './gaveteiro.service';

describe('Gaveteiro com trava — regra do QR', () => {
  const agora = new Date('2026-12-23T15:00:00Z');
  const depois = new Date('2026-12-23T23:00:00Z');
  const antes = new Date('2026-12-23T14:00:00Z');
  const r = (o: Partial<{ status: string; expiraEm: Date; armarioId: number; ativo: boolean }> = {}) => ({
    status: o.status ?? 'pendente',
    expiraEm: o.expiraEm ?? depois,
    gaveta: { armarioId: o.armarioId ?? 1, ativo: o.ativo ?? true },
  });

  it('abre código pendente, no prazo, do mesmo armário', () => {
    expect(motivoRecusa(r(), 1, agora)).toBeNull();
  });
  it('recusa código desconhecido, de outro armário, usado, cancelado, vencido ou de gaveta desativada', () => {
    expect(motivoRecusa(null, 1, agora)).toBe('código não reconhecido');
    expect(motivoRecusa(r({ armarioId: 2 }), 1, agora)).toBe('código é de outro armário');
    expect(motivoRecusa(r({ status: 'aberta' }), 1, agora)).toBe('código já usado');
    expect(motivoRecusa(r({ status: 'cancelada' }), 1, agora)).toBe('retirada cancelada');
    expect(motivoRecusa(r({ expiraEm: antes }), 1, agora)).toBe('código vencido');
    expect(motivoRecusa(r({ ativo: false }), 1, agora)).toBe('gaveta desativada');
  });
  it('pendente vencida aparece como "vencida" na tela', () => {
    expect(statusVisivel('pendente', antes, agora)).toBe('vencida');
    expect(statusVisivel('pendente', depois, agora)).toBe('pendente');
    expect(statusVisivel('aberta', antes, agora)).toBe('aberta');
  });
  it('códigos e chaves são aleatórios e só o hash é comparável', () => {
    const a = novoCodigoRetirada();
    const b = novoCodigoRetirada();
    expect(a).not.toBe(b);
    expect(a.startsWith('GV1-')).toBe(true);
    expect(hashSegredo(a)).toHaveLength(64);
    expect(hashSegredo(' ' + a + ' ')).toBe(hashSegredo(a));
    expect(novaChaveArmario(7).startsWith('ARM7-')).toBe(true);
  });
});
