/**
 * Entregas do motorista — o perfil `motorista` vê só o que saiu com ele e sobe
 * a foto do canhoto. Estes testes seguram as promessas da tela: só entrega
 * despachada pelo canal do motorista, nada de dinheiro, foto trocável só nas
 * primeiras horas, e o perfil não enxerga mais nada do ERP.
 */
import { ConflictException, NotFoundException } from '@nestjs/common';
import { CANAL_MOTORISTA, ENTREGUES_NA_TELA, HORAS_PARA_TROCAR_FOTO, ehEntregaDoMotorista, montarEntregas, podeTrocarFoto } from './entregas-motorista';
import { ExpedicoesService } from './expedicoes.service';
import { ACESSO_AREAS, perfilPodeAcessar } from '../common/rbac/acesso.config';

const AGORA = new Date('2026-12-10T18:00:00Z');
const exp = (over: Record<string, unknown>) => ({
  id: 1, numero: 'EXP-0001', pedidoId: 10, clienteId: 7, endereco: 'Rua do Cadastro, 10', cidadeUf: 'Barueri/SP', cep: '06400-000',
  nf: '1/002900', volumes: 2, pecas: 100, transportadora: CANAL_MOTORISTA, conferenciaStatus: 'despachado',
  dataSaida: new Date('2026-12-09T12:00:00Z'), canhotoEm: null,
  ...over,
});
const NOMES = new Map([[7, 'CLIENTE TESTE']]);
const PEDIDOS = new Map([[10, { id: 10, numero: 'PV10', instrucoesEntrega: null as unknown }]]);
const FOTO = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

describe('o que é entrega do motorista', () => {
  it('só o canal "MOTORISTA DA EMPRESA", sem depender de caixa ou espaço', () => {
    expect(ehEntregaDoMotorista('MOTORISTA DA EMPRESA')).toBe(true);
    expect(ehEntregaDoMotorista(' motorista da empresa ')).toBe(true);
    expect(ehEntregaDoMotorista('JAMEF')).toBe(false);
    expect(ehEntregaDoMotorista('LUCAS MOTOBOY')).toBe(false);
    expect(ehEntregaDoMotorista(null)).toBe(false);
  });

  it('trocar a foto: livre sem canhoto, permitido nas primeiras horas, fechado depois', () => {
    expect(podeTrocarFoto(null, AGORA)).toBe(true);
    expect(podeTrocarFoto(new Date(AGORA.getTime() - 2 * 3_600_000), AGORA)).toBe(true);
    expect(podeTrocarFoto(new Date(AGORA.getTime() - (HORAS_PARA_TROCAR_FOTO + 1) * 3_600_000), AGORA)).toBe(false);
  });
});

describe('lista de entregas do motorista', () => {
  it('não mostra o que não saiu, nem o que saiu por transportadora', () => {
    const r = montarEntregas([
      exp({}),
      exp({ id: 2, numero: 'EXP-0002', conferenciaStatus: 'conferida' }),
      exp({ id: 3, numero: 'EXP-0003', transportadora: 'JAMEF' }),
      exp({ id: 4, numero: 'EXP-0004', transportadora: null }),
    ] as never, NOMES, PEDIDOS, AGORA);
    expect(r.map((e) => e.numero)).toEqual(['EXP-0001']);
  });

  it('sem canhoto vem primeiro (saída mais recente no topo); entregues depois, limitadas', () => {
    const entregues = Array.from({ length: ENTREGUES_NA_TELA + 3 }, (_, i) =>
      exp({ id: 100 + i, numero: `EXP-1${String(i).padStart(2, '0')}`, canhotoEm: new Date(AGORA.getTime() - (i + 1) * 3_600_000) }));
    const r = montarEntregas([
      ...entregues,
      exp({ id: 5, numero: 'EXP-0005', dataSaida: new Date('2026-12-08T12:00:00Z') }),
      exp({ id: 6, numero: 'EXP-0006', dataSaida: new Date('2026-12-10T12:00:00Z') }),
    ] as never, NOMES, PEDIDOS, AGORA);
    expect(r.slice(0, 2).map((e) => e.numero)).toEqual(['EXP-0006', 'EXP-0005']);
    expect(r.filter((e) => e.entregue)).toHaveLength(ENTREGUES_NA_TELA);
    expect(r[2].numero).toBe('EXP-100'); // a entregue mais recente
    expect(r[1].diasNaRua).toBe(2);
  });

  it('não leva valor nem item: só o que serve para entregar', () => {
    const [e] = montarEntregas([exp({ itens: [{ descricao: 'POLO', valorUnit: 65.09 }], valorTotal: 6509 })] as never, NOMES, PEDIDOS, AGORA);
    expect(JSON.stringify(e)).not.toMatch(/valor|65\.09|6509|itens/i);
    expect(e).toMatchObject({ clienteNome: 'CLIENTE TESTE', pedidoNumero: 'PV10', nf: '1/002900', volumes: 2, pecas: 100, entregue: false, podeTrocarFoto: true });
  });

  it('endereço de entrega do pedido vale mais que o do cadastro', () => {
    const peds = new Map([[10, { id: 10, numero: 'PV10', instrucoesEntrega: {
      entrega: { razaoSocial: 'FILIAL ARAUCÁRIA', logradouro: 'Rod. BR-476, 1862', bairro: 'Thomaz Coelho', cidade: 'Araucária', uf: 'PR', cep: '83707-440' },
      instrucoes: 'Entregar na portaria 2',
    } }]]);
    const [e] = montarEntregas([exp({})] as never, NOMES, peds, AGORA);
    expect(e).toMatchObject({ recebedor: 'FILIAL ARAUCÁRIA', endereco: 'Rod. BR-476, 1862 — Thomaz Coelho', cidadeUf: 'Araucária/PR', cep: '83707-440', instrucoes: 'Entregar na portaria 2' });
    const [semInstr] = montarEntregas([exp({})] as never, NOMES, PEDIDOS, AGORA);
    expect(semInstr).toMatchObject({ recebedor: null, endereco: 'Rua do Cadastro, 10', cidadeUf: 'Barueri/SP' });
  });
});

describe('canhoto enviado pelo motorista', () => {
  const montar = (registro: Record<string, unknown> | null) => {
    const prisma = {
      expedicao: { findUnique: jest.fn().mockResolvedValue(registro), update: jest.fn().mockResolvedValue({}) },
      cliente: { findUnique: jest.fn().mockResolvedValue({ empresaId: 1 }) },
    };
    const arquivos = { guardar: jest.fn().mockResolvedValue('arq:canhotos/novo'), remover: jest.fn().mockResolvedValue(undefined), dataUri: jest.fn().mockResolvedValue(FOTO) };
    return { svc: new ExpedicoesService(prisma as never, {} as never, arquivos as never), prisma, arquivos };
  };

  it('grava a foto na entrega dele', async () => {
    const { svc, prisma, arquivos } = montar(exp({}));
    await expect(svc.canhotoDoMotorista(1, 1, FOTO)).resolves.toMatchObject({ ok: true });
    expect(arquivos.guardar).toHaveBeenCalledWith(FOTO, 'canhotos');
    expect(prisma.expedicao.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 1 }, data: expect.objectContaining({ canhotoImg: 'arq:canhotos/novo' }) }));
  });

  it('expedição de transportadora, ou que ainda não saiu, não existe para ele', async () => {
    for (const reg of [exp({ transportadora: 'JAMEF' }), exp({ conferenciaStatus: 'conferida' })]) {
      const { svc, prisma } = montar(reg);
      await expect(svc.canhotoDoMotorista(1, 1, FOTO)).rejects.toBeInstanceOf(NotFoundException);
      await expect(svc.verCanhotoDoMotorista(1, 1)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.expedicao.update).not.toHaveBeenCalled();
    }
  });

  it('troca a foto nas primeiras horas; depois disso recusa', async () => {
    const recente = montar(exp({ canhotoImg: 'arq:canhotos/antigo', canhotoEm: new Date(Date.now() - 3_600_000) }));
    await expect(recente.svc.canhotoDoMotorista(1, 1, FOTO)).resolves.toMatchObject({ ok: true });
    expect(recente.arquivos.remover).toHaveBeenCalledWith('arq:canhotos/antigo');
    const antigo = montar(exp({ canhotoImg: 'arq:canhotos/antigo', canhotoEm: new Date(Date.now() - (HORAS_PARA_TROCAR_FOTO + 2) * 3_600_000) }));
    await expect(antigo.svc.canhotoDoMotorista(1, 1, FOTO)).rejects.toBeInstanceOf(ConflictException);
    expect(antigo.prisma.expedicao.update).not.toHaveBeenCalled();
  });
});

describe('perfil motorista', () => {
  it('enxerga só as entregas — nem expedição, nem estoque, nem dinheiro', () => {
    expect(ACESSO_AREAS.motorista).toEqual(['entregas']);
    for (const area of ['expedicao', 'estoque', 'dashboard', 'vendas', 'clientes', 'receber', 'pagar', 'diretoria', 'producao'] as const) {
      expect(perfilPodeAcessar('motorista', area)).toBe(false);
    }
  });

  it('a expedição não ganhou a tela do motorista, e o motorista não ganhou a dela', () => {
    expect(perfilPodeAcessar('expedicao', 'entregas')).toBe(false);
    expect(perfilPodeAcessar('motorista', 'expedicao')).toBe(false);
  });
});
