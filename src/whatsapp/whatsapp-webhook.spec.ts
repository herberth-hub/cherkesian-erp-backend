import { ForbiddenException } from '@nestjs/common';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappService } from './whatsapp.service';

/** Webhook público: só com a chave; robô comercial desligado não responde número real. */
describe('whatsapp: webhook protegido', () => {
  function montar(cfg: Record<string, unknown> | null) {
    const conversa = { id: 1, estado: 'bot', nome: null, telefone: '5511999999999' };
    const prisma = {
      whatsAppConfig: {
        findUnique: jest.fn(async () => cfg),
        upsert: jest.fn(async ({ create }: { create: Record<string, unknown> }) => { cfg = { ...(cfg ?? {}), ...create }; return cfg; }),
      },
      whatsAppConversa: { upsert: jest.fn(async () => conversa), findUnique: jest.fn(async () => conversa), update: jest.fn(async () => conversa) },
      whatsAppMensagem: { create: jest.fn(async () => ({})) },
    };
    const svc = new WhatsappService(prisma as never, { get: () => undefined } as never);
    const pensar = jest.spyOn(svc as never, 'pensar' as never).mockResolvedValue('oi' as never);
    const receber = jest.spyOn(svc, 'receberMensagem');
    const ctl = new WhatsappController(svc);
    return { svc, ctl, pensar, receber, prisma, cfg: () => cfg };
  }
  const req = { ip: '1.2.3.4' } as never;
  const zapi = { phone: '5511999999999', text: { message: 'quero 10 polos' }, senderName: 'Ana', instanceId: 'INST1' };

  afterEach(() => jest.restoreAllMocks());

  it('sem a chave ou com chave errada: recusa e não registra nada', async () => {
    const { ctl, receber } = montar({ verifyToken: 'segredo123', phoneId: 'INST1', ativo: true });
    await expect(ctl.webhook(req, zapi, undefined as never)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(ctl.webhook(req, zapi, 'errada')).rejects.toBeInstanceOf(ForbiddenException);
    expect(receber).not.toHaveBeenCalled();
  });

  it('config sem chave: recusa sempre (nunca aceita aberto)', async () => {
    const { ctl } = montar({ verifyToken: null, phoneId: 'INST1', ativo: true });
    await expect(ctl.webhook(req, zapi, '')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('chave certa + robô ativo: o robô responde', async () => {
    const { ctl, pensar, receber } = montar({ verifyToken: 'segredo123', phoneId: 'INST1', ativo: true, provedor: 'zapi' });
    await ctl.webhook(req, zapi, 'segredo123');
    expect(receber).toHaveBeenCalledWith(1, '5511999999999', 'quero 10 polos', 'Ana', true);
    expect(pensar).toHaveBeenCalled();
  });

  it('robô comercial desligado: registra a mensagem mas não responde', async () => {
    const { ctl, pensar, prisma } = montar({ verifyToken: 'segredo123', phoneId: 'INST1', ativo: false, provedor: 'zapi' });
    await ctl.webhook(req, zapi, 'segredo123');
    expect(prisma.whatsAppMensagem.create).toHaveBeenCalled();
    expect(pensar).not.toHaveBeenCalled();
  });

  it('simulador continua respondendo com o robô desligado', async () => {
    const { svc, pensar } = montar({ verifyToken: 'segredo123', ativo: false });
    await svc.receberMensagem(1, '5511900000000', 'oi');
    expect(pensar).toHaveBeenCalled();
  });

  it('mensagem de outra instância da Z-API é ignorada', async () => {
    const { ctl, receber } = montar({ verifyToken: 'segredo123', phoneId: 'INST1', ativo: true });
    await ctl.webhook(req, { ...zapi, instanceId: 'OUTRA' }, 'segredo123');
    expect(receber).not.toHaveBeenCalled();
  });

  it('verificação da Meta: só devolve o desafio com a chave', async () => {
    const { ctl } = montar({ verifyToken: 'segredo123' });
    await expect(ctl.verify('abc', 'errada', '')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(ctl.verify('abc', 'segredo123', '')).resolves.toBe('abc');
  });

  it('salvar a configuração gera a chave e não apaga a existente', async () => {
    const { svc, cfg } = montar(null);
    await svc.salvarConfig(1, { provedor: 'zapi' });
    const gerada = cfg()?.verifyToken as string;
    expect(gerada).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    await svc.salvarConfig(1, { provedor: 'zapi', ativo: true });
    expect(cfg()?.verifyToken).toBe(gerada);
  });
});
