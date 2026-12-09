/**
 * Carrega do banco o que o plano de embalagem e a COTAÇÃO DE FRETE precisam.
 * A conta é do `plano-embalagem.ts` (pura); aqui só se lê.
 *
 * Fica fora do service porque dois lugares usam a mesma leitura: a tela (via
 * EmbalagensService) e o PDF (DocumentosService) — e os dois têm de dizer o
 * MESMO número ao cliente e à transportadora.
 */
import type { PrismaClient } from '@prisma/client';
import {
  ItemPlano,
  PlanoEmbalagem,
  TipoVolume,
  planoDeEmbalagem,
  textoDaCotacao,
} from './plano-embalagem';

type Db = Pick<PrismaClient, 'empresa' | 'produto' | 'embalagem' | 'pedido' | 'clienteUnidade' | 'filial'>;

export const tipoVolume = (v: unknown): TipoVolume | null => (v === 'caixa' || v === 'fardo' ? v : null);

export async function carregarPlano(
  db: Pick<Db, 'empresa' | 'produto' | 'embalagem'>,
  empresaId: number,
  itens: ItemPlano[],
  preferencia: TipoVolume | null,
): Promise<PlanoEmbalagem> {
  const ids = [...new Set(itens.map((i) => i.produtoId).filter((x): x is number => x != null))];
  const [emp, produtos] = await Promise.all([
    db.empresa.findUnique({ where: { id: empresaId }, select: { pesoEmbalagemUnit: true } }),
    ids.length
      ? db.produto.findMany({
        where: { id: { in: ids }, empresaId },
        select: { id: true, codigo: true, descricao: true, pesoUnitario: true, pesoPorTamanho: true, caixaId: true, pecasPorCaixa: true, fardoId: true, pecasPorFardo: true },
      })
      : Promise.resolve([]),
  ]);
  const embIds = [...new Set(produtos.flatMap((p) => [p.caixaId, p.fardoId]).filter((x): x is number => x != null))];
  const embalagens = embIds.length ? await db.embalagem.findMany({ where: { id: { in: embIds }, empresaId } }) : [];
  return planoDeEmbalagem(itens, produtos, embalagens, { pesoEmbalagemUnit: emp?.pesoEmbalagemUnit, preferencia });
}

export interface Ponta {
  nome: string;
  documento: string | null;
  endereco: string | null;
  cidadeUf: string | null;
  cep: string | null;
  telefone: string | null;
}

export interface CotacaoDoPedido {
  pedido: { id: number; numero: string; etapa: string; clienteId: number; valorTotal: number; embalagemPreferida: TipoVolume | null; vendedorId: number | null; criadoPor: string | null; frete: string | null };
  itens: Array<{ descricao: string; cor: string | null; quantidade: number }>;
  remetente: Ponta;
  destinatario: Ponta;
  /** De onde veio o endereço de entrega — para a tela dizer e ninguém cotar para o lugar errado. */
  origemDestino: 'instrucoes' | 'unidade' | 'cadastro';
  plano: PlanoEmbalagem;
  /** O mesmo pedido na OUTRA embalagem (só quando algum produto aceita as duas). */
  alternativa: PlanoEmbalagem | null;
  /** Mensagem pronta (WhatsApp/e-mail). Só existe com o plano completo. */
  texto: string | null;
}

const limpo = (v: unknown): string | null => {
  const s = String(v ?? '').trim();
  return s || null;
};
const cidadeUf = (municipio: unknown, uf: unknown): string | null => {
  const m = limpo(municipio), u = limpo(uf);
  return m && u ? `${m}/${u}` : m ?? u;
};
const rua = (logradouro: unknown, numero: unknown, bairro: unknown): string | null => {
  const a = [limpo(logradouro), limpo(numero)].filter(Boolean).join(', ');
  return [a, limpo(bairro)].filter(Boolean).join(' — ') || null;
};

export async function cotacaoDoPedido(db: Db, empresaId: number, pedidoId: number): Promise<CotacaoDoPedido | null> {
  const pedido = await db.pedido.findFirst({
    where: { id: pedidoId, empresaId },
    include: { itens: { orderBy: { id: 'asc' } }, cliente: true, filial: true },
  });
  if (!pedido) return null;

  // Remetente: a filial emissora do pedido; sem ela, a matriz.
  const filial = pedido.filial
    ?? await db.filial.findFirst({ where: { empresaId, matriz: true }, orderBy: { id: 'asc' } });
  const remetente: Ponta = {
    nome: filial?.nomeFantasia || filial?.nome || 'Grupo Cherkesian',
    documento: limpo(filial?.cnpj),
    endereco: rua(filial?.logradouro, filial?.numeroEndereco, filial?.bairro),
    cidadeUf: cidadeUf(filial?.municipio, filial?.uf),
    cep: limpo(filial?.cep),
    telefone: limpo(filial?.telefone),
  };

  // Destino, do mais específico para o mais geral: instrução de entrega do
  // pedido → unidade do cliente escolhida no pedido → cadastro do cliente.
  const c = pedido.cliente;
  const inst = ((pedido.instrucoesEntrega as { entrega?: Record<string, unknown> } | null)?.entrega) ?? null;
  const unidade = pedido.clienteUnidadeId
    ? await db.clienteUnidade.findUnique({ where: { id: pedido.clienteUnidadeId } })
    : null;
  let destinatario: Ponta;
  let origemDestino: CotacaoDoPedido['origemDestino'];
  if (inst && (limpo(inst.cidade) || limpo(inst.cep))) {
    origemDestino = 'instrucoes';
    destinatario = {
      nome: limpo(inst.razaoSocial) ?? c.nome,
      documento: limpo(c.cnpjCpf),
      endereco: rua(inst.logradouro, null, inst.bairro),
      cidadeUf: cidadeUf(inst.cidade, inst.uf),
      cep: limpo(inst.cep),
      telefone: limpo(c.telefone),
    };
  } else if (unidade && (limpo(unidade.municipio) || limpo(unidade.cep))) {
    origemDestino = 'unidade';
    destinatario = {
      nome: `${c.nome} — ${unidade.nome}`,
      documento: limpo(unidade.cnpjCpf) ?? limpo(c.cnpjCpf),
      endereco: rua(unidade.logradouro, unidade.numeroEndereco, unidade.bairro),
      cidadeUf: cidadeUf(unidade.municipio, unidade.uf),
      cep: limpo(unidade.cep),
      telefone: limpo(c.telefone),
    };
  } else {
    origemDestino = 'cadastro';
    destinatario = {
      nome: c.nome,
      documento: limpo(c.cnpjCpf),
      endereco: rua(c.logradouro, c.numeroEndereco, c.bairro),
      cidadeUf: cidadeUf(c.municipio, c.uf) ?? limpo(c.cidadeUf),
      cep: limpo(c.cep),
      telefone: limpo(c.telefone),
    };
  }

  const itens: ItemPlano[] = pedido.itens.map((i) => ({
    produtoId: i.produtoId,
    descricao: i.descricao,
    quantidade: i.quantidade,
    grade: i.grade as Record<string, number> | null,
  }));
  const preferencia = tipoVolume(pedido.embalagemPreferida);
  const plano = await carregarPlano(db, empresaId, itens, preferencia);
  let alternativa: PlanoEmbalagem | null = null;
  if (plano.podeEscolher) {
    const usado: TipoVolume = preferencia ?? 'caixa';
    alternativa = await carregarPlano(db, empresaId, itens, usado === 'caixa' ? 'fardo' : 'caixa');
  }

  const valorTotal = Number(pedido.valorTotal) || 0;
  const texto = plano.completo
    ? textoDaCotacao({
      pedido: pedido.numero,
      remetente,
      destinatario,
      valorMercadoria: valorTotal,
      plano,
    })
    : null;

  return {
    pedido: {
      id: pedido.id, numero: pedido.numero, etapa: pedido.etapa, clienteId: pedido.clienteId, valorTotal,
      embalagemPreferida: preferencia, vendedorId: pedido.vendedorId ?? null, criadoPor: pedido.criadoPor ?? null, frete: pedido.frete ?? null,
    },
    itens: pedido.itens.map((i) => ({ descricao: i.descricao, cor: i.cor ?? null, quantidade: i.quantidade })),
    remetente,
    destinatario,
    origemDestino,
    plano,
    alternativa,
    texto,
  };
}

/** O que falta para a cotação poder sair — em português, para a tela e para o erro. */
export function oQueFaltaNoPlano(plano: PlanoEmbalagem): string | null {
  if (plano.completo) return null;
  if (!plano.pecas) return 'O pedido não tem peças.';
  const partes: string[] = [];
  if (plano.pecasSemEmbalagem > 0) partes.push(`${plano.pecasSemEmbalagem} peça(s) sem embalagem-padrão`);
  if (plano.pecasSemPeso > 0) partes.push(`${plano.pecasSemPeso} peça(s) sem peso`);
  if (!partes.length) partes.push('embalagem sem as três medidas (comprimento, largura e altura)');
  return `Fora da política de expedição: ${partes.join(' e ')}. Preencha a aba Embalagem do(s) produto(s).`;
}
