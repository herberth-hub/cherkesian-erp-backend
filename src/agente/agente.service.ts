import Anthropic from '@anthropic-ai/sdk';
import { Workbook } from 'exceljs';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Acesso } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../auth/auth.types';
import { Area, ehLoginDoDono, perfilPodeAcessar, podeVerDinheiroDaEmpresa } from '../common/rbac/acesso.config';
import { PedidosService } from '../pedidos/pedidos.service';
import { ClientesService } from '../clientes/clientes.service';
import { RhService } from '../rh/rh.service';
import { CreateClienteDto } from '../clientes/dto/create-cliente.dto';
import { CreatePedidoDto } from '../pedidos/dto/create-pedido.dto';
import { buscarClientes, buscarProdutos, normCod, normTxt } from './busca-erp';
import { AVISO_ANTECIPADO, resumoAntecipados } from '../financeiro/antecipacao.util';

/** Mensagem trocada com o assistente (texto simples, sem blocos de ferramenta). */
export interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
}

/** Arquivo anexado pelo usuário para o assistente ler (base64). */
export interface AnexoIn {
  nome: string;
  mediaType: string;
  data: string; // base64 (sem o prefixo data:)
}

import { slidesDoPptx } from '../equipe/arquivo-modelo';

const IMAGENS_SUPORTADAS = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/** Proposta de ação registrada durante a conversa, aguardando confirmação do usuário. */
export interface PropostaAcao {
  id: string;
  tipo: string;
  descricao: string;
  dados: Record<string, unknown>;
}

export interface Ferramenta {
  def: Anthropic.Tool;
  areas: Area[];
  run: (empresaId: number, input: Record<string, unknown>) => Promise<unknown>;
}

const num = (v: unknown) => Number(v ?? 0);
const clampLimite = (v: unknown, def = 20) => Math.min(Math.max(Number(v ?? def) || def, 1), 100);

/** Áreas exigidas por cada tipo de AÇÃO (usado no gate das ferramentas e no /executar). */
const ACOES_AREAS: Record<string, Area[]> = {
  criar_cliente: ['clientes'],
  criar_orcamento: ['vendas'],
  aprovar_pedido: ['vendas'],
  gerar_op: ['pcp', 'producao'],
};

/**
 * Fase 5 (SPEC §6) — Agente de IA operando o ERP via *tool use*.
 *
 * Consultas: ferramentas de LEITURA escopadas por empresaId e liberadas por RBAC.
 * Ações: o agente PROPÕE (criar cliente/orçamento, aprovar pedido, gerar OP); a
 * execução real só acontece após o usuário CONFIRMAR na tela, via /agente/executar,
 * reusando as regras de negócio dos serviços (Pedidos/Clientes) — com RBAC + auditoria.
 *
 * Sem ANTHROPIC_API_KEY, devolve um aviso amigável (a tela funciona, mas sem IA).
 */
@Injectable()
export class AgenteService {
  private readonly logger = new Logger(AgenteService.name);
  private readonly client: Anthropic | null;
  private readonly model: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly pedidos: PedidosService,
    private readonly clientes: ClientesService,
    private readonly rh: RhService,
  ) {
    const apiKey = this.config.get<string>('ANTHROPIC_API_KEY');
    this.client = apiKey ? new Anthropic({ apiKey }) : null;
    this.model = this.config.get<string>('AGENT_MODEL') || 'claude-opus-4-8';
  }

  configurado(): boolean {
    return this.client !== null;
  }

  async chat(user: AuthUser, mensagem: string, historico: ChatMsg[] = [], anexos: AnexoIn[] = []) {
    if (!this.client) {
      return {
        resposta:
          'O Assistente de IA ainda não está configurado. Peça ao administrador para definir a variável ANTHROPIC_API_KEY no servidor.',
        configurado: false,
        acoes: [],
      };
    }

    const propostas: PropostaAcao[] = [];
    const ferramentas = this.montarFerramentas(user, propostas).filter((f) =>
      f.areas.some((a) => perfilPodeAcessar(user.acesso, a)),
    );
    const tools = ferramentas.map((f) => f.def);

    const anexoBlocks = await this.blocosAnexos(anexos);
    const conteudoUser: string | Anthropic.ContentBlockParam[] = anexoBlocks.length
      ? [{ type: 'text', text: mensagem || 'Analise os arquivos anexados e me responda.' }, ...anexoBlocks]
      : mensagem;
    const messages: Anthropic.MessageParam[] = [
      ...historico
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.content)
        .slice(-12)
        .map((m) => ({ role: m.role, content: m.content })),
      { role: 'user' as const, content: conteudoUser },
    ];

    try {
      for (let i = 0; i < 6; i++) {
        const resp = await this.client.messages.create({
          model: this.model,
          max_tokens: anexoBlocks.length ? 3600 : 2048,
          system: this.systemPrompt(user, ferramentas),
          tools,
          messages,
        });

        if (resp.stop_reason !== 'tool_use') {
          const resposta = resp.content
            .filter((b): b is Anthropic.TextBlock => b.type === 'text')
            .map((b) => b.text)
            .join('\n')
            .trim();
          return { resposta: resposta || 'Não consegui elaborar uma resposta.', configurado: true, acoes: propostas };
        }

        messages.push({ role: 'assistant', content: resp.content });
        const resultados: Anthropic.ToolResultBlockParam[] = [];
        for (const bloco of resp.content) {
          if (bloco.type !== 'tool_use') continue;
          const ferr = ferramentas.find((f) => f.def.name === bloco.name);
          let saida: unknown;
          try {
            saida = ferr
              ? await ferr.run(user.empresaId, (bloco.input ?? {}) as Record<string, unknown>)
              : { erro: 'Ferramenta indisponível para o seu perfil.' };
          } catch (e) {
            this.logger.error(`Ferramenta ${bloco.name} falhou: ${String(e)}`);
            saida = { erro: e instanceof Error ? e.message : 'Falha ao consultar os dados.' };
          }
          resultados.push({
            type: 'tool_result',
            tool_use_id: bloco.id,
            content: JSON.stringify(saida).slice(0, 12000),
          });
        }
        messages.push({ role: 'user', content: resultados });
      }
      return {
        resposta: 'A consulta ficou complexa demais. Reformule a pergunta de forma mais específica, por favor.',
        configurado: true,
        acoes: propostas,
      };
    } catch (e) {
      this.logger.error(`Erro no agente: ${String(e)}`);
      return {
        resposta: 'Tive um problema ao falar com o serviço de IA. Tente novamente em instantes.',
        configurado: true,
        acoes: [],
      };
    }
  }

  /** Converte os anexos do usuário em blocos de conteúdo p/ o Claude ler
   *  (imagem, PDF nativo, planilha Excel→texto, CSV/texto). Máx. 6 arquivos. */
  async blocosAnexos(anexos: AnexoIn[] = []): Promise<Anthropic.ContentBlockParam[]> {
    const blocks: Anthropic.ContentBlockParam[] = [];
    for (const a of (anexos || []).slice(0, 6)) {
      const nome = (a?.nome || 'arquivo').slice(0, 200);
      const mt = (a?.mediaType || '').toLowerCase();
      const data = a?.data || '';
      if (!data) continue;
      try {
        if (mt.startsWith('image/')) {
          const media = IMAGENS_SUPORTADAS.includes(mt) ? mt : 'image/png';
          blocks.push({ type: 'image', source: { type: 'base64', media_type: media as Anthropic.Base64ImageSource['media_type'], data } });
        } else if (mt === 'application/pdf' || /\.pdf$/i.test(nome)) {
          blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data }, title: nome });
        } else if (mt.includes('spreadsheet') || mt.includes('excel') || /\.xlsx?$/i.test(nome)) {
          const txt = await this.excelParaTexto(data);
          blocks.push({ type: 'text', text: `Conteúdo da planilha "${nome}" (separado por ;):\n${txt}` });
        } else if (/presentationml|powerpoint/.test(mt) || /\.pptx$/i.test(nome)) {
          // PowerPoint é um zip: lido como texto virava lixo binário. Sai o texto
          // de cada slide e quantas imagens ele tem (o print sai por print_do_arquivo).
          const slides = await slidesDoPptx(Buffer.from(data, 'base64'));
          blocks.push({ type: 'text', text: `PowerPoint "${nome}" (${slides.length} slides):\n${slides.map((x) => `Slide ${x.numero}: ${x.texto || '(sem texto)'} · ${x.imagens.length} imagem(ns)`).join('\n')}` });
        } else if (mt.startsWith('text/') || /\.(csv|txt|tsv)$/i.test(nome)) {
          const txt = Buffer.from(data, 'base64').toString('utf8').slice(0, 60000);
          blocks.push({ type: 'text', text: `Conteúdo do arquivo "${nome}":\n${txt}` });
        } else {
          const txt = Buffer.from(data, 'base64').toString('utf8').slice(0, 20000);
          blocks.push({ type: 'text', text: `Arquivo "${nome}" (interpretado como texto):\n${txt}` });
        }
      } catch (e) {
        blocks.push({ type: 'text', text: `(Não consegui ler o arquivo "${nome}": ${e instanceof Error ? e.message : 'erro'})` });
      }
    }
    return blocks;
  }

  /** Lê um .xlsx (base64) e devolve o conteúdo das planilhas como texto (CSV). */
  private async excelParaTexto(base64: string): Promise<string> {
    const buf = Buffer.from(base64, 'base64');
    const wb = new Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const partes: string[] = [];
    wb.eachSheet((ws) => {
      const linhas: string[] = [];
      ws.eachRow({ includeEmpty: false }, (row) => {
        const cells: string[] = [];
        row.eachCell({ includeEmpty: true }, (cell) => cells.push(this.celStr(cell.value)));
        linhas.push(cells.join(';'));
      });
      if (linhas.length) partes.push(`# Planilha: ${ws.name}\n${linhas.join('\n')}`);
    });
    return partes.join('\n\n').slice(0, 90000) || '(planilha vazia)';
  }

  private celStr(v: unknown): string {
    if (v == null) return '';
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.text != null) return String(o.text);
      if (o.result != null) return String(o.result);
      if (o.richText && Array.isArray(o.richText)) return (o.richText as Array<{ text?: string }>).map((r) => r.text || '').join('');
      if (o.hyperlink != null) return String(o.hyperlink);
      return '';
    }
    return String(v);
  }

  /** Executa uma ação previamente PROPOSTA pelo agente, após confirmação do usuário. */
  async executar(user: AuthUser, tipo: string, dados: Record<string, unknown>) {
    const areas = ACOES_AREAS[tipo];
    if (!areas) throw new BadRequestException('Ação desconhecida.');
    if (!areas.some((a) => perfilPodeAcessar(user.acesso, a))) {
      throw new ForbiddenException('Seu perfil não pode executar esta ação.');
    }
    const eId = user.empresaId;
    switch (tipo) {
      case 'criar_cliente': {
        const r = await this.clientes.create(dados as unknown as CreateClienteDto, eId);
        // CNPJ: completa endereço fiscal/IBGE pela Receita já no cadastro, para a NF
        // não travar depois (CPF não tem consulta). Falhar aqui não desfaz o cadastro.
        let extra = '';
        if (String(r.cnpjCpf ?? '').replace(/\D/g, '').length === 14) {
          try {
            await this.clientes.completarFiscal(r.id, eId, false, user);
            extra = ' Endereço fiscal completado pela Receita (CNPJ).';
          } catch (e) {
            extra = ` (Não consegui completar o endereço fiscal: ${(e as Error).message})`;
          }
        }
        return { ok: true, resumo: `Cliente "${r.nome}" cadastrado (código #${r.id}).${extra}`, resultado: r };
      }
      case 'criar_orcamento': {
        const r = await this.pedidos.create(dados as unknown as CreatePedidoDto, eId, user.usuario);
        return { ok: true, resumo: `Orçamento ${r.numero} criado — total R$ ${num(r.valorTotal).toFixed(2)}.`, resultado: r };
      }
      case 'aprovar_pedido': {
        const r = await this.pedidos.aprovar(Number(dados.pedidoId), eId);
        return { ok: true, resumo: `Pedido ${r.numero} aprovado (etapa: ${r.etapa}).`, resultado: r };
      }
      case 'gerar_op': {
        const r: any = await this.pedidos.gerarOp(Number(dados.pedidoId), eId);
        let resumo: string;
        if (r.status === 'op_gerada') resumo = `OP ${r.op.numero} gerada (${r.op.quantidade} peças). Pedido em produção.`;
        else if (r.status === 'bloqueado_material')
          resumo = `Material insuficiente — geradas ${r.ordensCompra.length} ordem(ns) de compra: ${r.ordensCompra.map((o: any) => o.numero).join(', ')}.`;
        else if (r.status === 'bloqueado_piloto') resumo = 'Bloqueado: cliente novo exige peça-piloto aprovada antes da OP.';
        else resumo = 'Ação processada.';
        return { ok: true, resumo, resultado: r };
      }
      default:
        throw new BadRequestException('Ação desconhecida.');
    }
  }

  // ===== System prompt =====
  private systemPrompt(user: AuthUser, ferramentas: Ferramenta[]): string {
    const hoje = new Date().toLocaleDateString('pt-BR');
    const listaFerr = ferramentas.map((f) => `- ${f.def.name}: ${f.def.description}`).join('\n');
    return [
      'Você é o assistente interno do Cherkesian ERP, sistema do Grupo Cherkesian (fábrica de uniformes profissionais).',
      `Hoje é ${hoje}. Você conversa com ${user.nome} (usuário "${user.usuario}", perfil "${user.acesso}").`,
      '',
      'Regras:',
      '- Responda SEMPRE em português do Brasil, de forma objetiva e cordial.',
      '- Use as ferramentas de CONSULTA para obter dados REAIS antes de responder. NUNCA invente números, valores ou nomes.',
      '- Valores em reais (R$). Datas no formato dd/mm/aaaa.',
      '- Seja conciso: prefira listas curtas e totais.',
      '',
      'AÇÕES (criar cliente, criar orçamento, aprovar pedido, gerar OP): quando o usuário pedir para EXECUTAR algo,',
      'chame a ferramenta de ação correspondente com os dados. IMPORTANTE: a ação NÃO é executada na hora —',
      'ela vira uma PROPOSTA que aparece na tela para o usuário CONFIRMAR ou CANCELAR. Depois de chamar a ferramenta',
      'de ação, apenas confirme em uma frase que registrou a proposta e peça a confirmação. Não afirme que já foi feito.',
      'Se faltar informação para a ação (ex.: itens do orçamento), pergunte antes de propor.',
      '',
      'SUPORTE COMERCIAL (montar orçamento para o cliente):',
      '- Aja como um assistente comercial completo. O usuário pode estar DIRIGINDO e falando por voz, e pode anexar',
      '  fotos/PDF/planilha do pedido do cliente. Leia os anexos e extraia cliente, itens, quantidades, tamanhos e valores.',
      '- Para o orçamento você precisa de: CLIENTE + ITENS (descrição, quantidade e valor unitário). Se o cliente não',
      '  existir, proponha criar_cliente antes (ou inclua no fluxo). Consulte listar_produtos para sugerir o preço de',
      '  catálogo quando o usuário não informar o valor, e listar_clientes para achar o cliente.',
      '- Se algo estiver faltando ou ambíguo (tamanho, cor, quantidade, preço, prazo, forma de pagamento), PERGUNTE de',
      '  forma curta e objetiva, UMA pergunta por vez, até ter tudo. Só então proponha criar_orcamento.',
      '- Depois que o orçamento for criado, avise que a PROPOSTA em PDF pode ser gerada ali na tela para enviar ao cliente.',
      '- Respostas CURTAS e faladas de forma natural (podem ser lidas em voz alta no carro). Evite listas longas e jargão.',
      '',
      'Ferramentas disponíveis para o seu perfil:',
      listaFerr || '(nenhuma — informe que o perfil não tem operações liberadas)',
    ].join('\n');
  }

  /**
   * Ferramentas para a EQUIPE VIRTUAL (agentes no Telegram): as mesmas consultas,
   * com o mesmo RBAC do usuário em nome de quem o agente trabalha — mas as AÇÕES
   * rodam na hora (o Herberth deu autonomia à equipe em 11/12/2026). Cada execução
   * passa por `executar`, que confere o perfil de novo e usa as regras dos serviços.
   */
  /** O que o robô faz quando o crédito barra o orçamento (sem inventar quem libera). */
  static readonly INSTRUCAO_CREDITO = 'Orçamento NÃO criado. Se o pagamento é À VISTA: se a pessoa já disse sim (qualquer "sim/pode/ok/confirmo") chame criar_orcamento DE NOVO agora com formaPagamento "à vista" e a_vista_confirmado=true; se ainda não perguntou, pergunte UMA vez. A PRAZO: só um administrador libera, no ERP › Clientes › (cliente) › Crédito › Liberar. Nenhum colega da equipe virtual (Bia, Ricardo…) libera crédito: não ofereça chamar ninguém nem repita a pergunta.';

  ferramentasAutonomas(user: AuthUser): Ferramenta[] {
    return this.montarFerramentas(user, [], true).filter((f) => f.areas.some((a) => perfilPodeAcessar(user.acesso, a)));
  }

  // ===== Registro de ferramentas (consultas + ações) =====
  private montarFerramentas(user: AuthUser, propostas: PropostaAcao[], autonomo = false): Ferramenta[] {
    const verDinheiro = podeVerDinheiroDaEmpresa(user.acesso);
    const acao = (
      name: keyof typeof ACOES_AREAS,
      def: Anthropic.Tool,
      validar: (empresaId: number, input: Record<string, unknown>) => Promise<{ dados: Record<string, unknown>; descricao: string }>,
    ): Ferramenta => ({
      def,
      areas: ACOES_AREAS[name],
      run: async (empresaId, input) => {
        if (autonomo) {
          const { dados, descricao } = await validar(empresaId, input);
          try {
            const r = await this.executar(user, name, dados);
            return { executado: true, acao: descricao, resumo: r.resumo };
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (name === 'criar_orcamento' && /restri[çc][ãa]o de cr[ée]dito/i.test(msg)) return { erro: msg, instrucao: AgenteService.INSTRUCAO_CREDITO };
            throw e;
          }
        }
        try {
          if (propostas.length >= 5) return { erro: 'Muitas ações pendentes. Peça ao usuário para confirmá-las primeiro.' };
          const { dados, descricao } = await validar(empresaId, input);
          propostas.push({ id: 'act' + (propostas.length + 1), tipo: name, descricao, dados });
          return {
            proposta_registrada: true,
            resumo: descricao,
            instrucao: 'A ação NÃO foi executada. Uma proposta foi criada para o usuário confirmar na tela. Apenas informe que registrou a proposta e aguarde a confirmação.',
          };
        } catch (e) {
          return { erro: e instanceof Error ? e.message : 'Não foi possível preparar a ação.' };
        }
      },
    });

    return [
      // ===== CONSULTAS =====
      {
        areas: ['dashboard'],
        // A descrição muda com o perfil DE PROPÓSITO: é ela que o modelo lê para
        // decidir se usa a ferramenta. Prometer "total a receber" a quem não pode
        // ver faria o assistente oferecer um número que depois não vem.
        def: {
          name: 'consultar_dashboard',
          description: verDinheiro
            ? 'Visão geral: pedidos por etapa, OPs por status, total a receber em aberto, títulos vencidos e materiais abaixo do mínimo.'
            : 'Visão geral operacional: pedidos por etapa, OPs por status e materiais abaixo do mínimo. NÃO traz valores financeiros.',
          input_schema: { type: 'object', properties: {} },
        },
        run: (empresaId) => this.dashboard(empresaId, verDinheiro),
      },
      {
        areas: ['vendas'],
        def: { name: 'listar_pedidos', description: 'Lista pedidos/orçamentos (cliente, valor, status, etapa). Filtre por etapa quando útil.', input_schema: { type: 'object', properties: { etapa: { type: 'string', enum: ['orcamento', 'aprovado', 'piloto', 'material', 'compra', 'producao', 'estoque', 'expedicao'] }, limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.pedidosLista(empresaId, input),
      },
      {
        areas: ['vendas', 'pcp'],
        def: { name: 'detalhar_pedido', description: 'Detalhes de UM pedido: cliente, status, etapa, forma de pagamento, observações e itens (descrição, qtd, valor). Informe o número (ex.: PV01) ou o id.', input_schema: { type: 'object', properties: { pedido: { type: 'string', description: 'Número (PV01) ou id do pedido.' } }, required: ['pedido'] } },
        run: (empresaId, input) => this.detalharPedido(empresaId, input),
      },
      {
        areas: ['clientes'],
        def: { name: 'listar_clientes', description: 'Procura clientes por nome, fantasia, CNPJ/CPF (com ou sem pontuação) ou cidade — sem acento. Devolve o id (use em criar_orcamento), CNPJ/CPF, cidade e se o endereço já está cadastrado. SEMPRE procure antes de cadastrar: procure pelo documento e pelo nome.', input_schema: { type: 'object', properties: { busca: { type: 'string' }, limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.clientesLista(empresaId, input),
      },
      {
        areas: ['vendas', 'clientes'],
        def: { name: 'consultar_contratos', description: 'Contratos de clientes: cliente, vendedor da carteira, empresa emissora, forma/condição de pagamento, prazo e a TABELA DE PREÇO (produtos e preço fixo). Use para "qual o contrato do cliente X", "preço do produto no contrato", "condição de pagamento do contrato".', input_schema: { type: 'object', properties: { cliente: { type: 'string', description: 'Nome do cliente ou vendedor (opcional).' }, somente_ativos: { type: 'boolean' } } } },
        run: (empresaId, input) => this.contratosLista(empresaId, input),
      },
      {
        areas: ['crm'],
        def: { name: 'consultar_leads', description: 'Funil de vendas (CRM): leads/prospects com etapa, valor estimado, vendedor, próxima ação e contato. Filtre por etapa. Use para "meus leads", "o que tem no funil", "leads em negociação".', input_schema: { type: 'object', properties: { etapa: { type: 'string', enum: ['novo', 'contato', 'qualificado', 'proposta', 'negociacao', 'ganho', 'perdido'] }, busca: { type: 'string' } } } },
        run: (empresaId, input) => this.leadsLista(empresaId, input, user),
      },
      {
        areas: ['precificacao', 'cadastros'],
        def: { name: 'listar_produtos', description: 'Procura produtos do catálogo por CÓDIGO (PRD-CAL-0007, CAL-0007 ou 0007 — o código impresso na etiqueta "REF ..."), referência do cliente, nome (sem acento; ex.: "calca cos elastico"), cor ou cliente (ex.: CONSIGAZ). Devolve produtoId, descrição, cor, grade e PREÇO de venda do cadastro. Use antes de criar_orcamento e NÃO pergunte o preço se preco_base vier preenchido.', input_schema: { type: 'object', properties: { busca: { type: 'string' }, limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.produtosLista(empresaId, input),
      },
      {
        areas: ['estoque'],
        def: { name: 'consultar_estoque_materiais', description: 'Saldo de matéria-prima/insumos (código, descrição, saldo, mínimo, unidade). Use somente_abaixo_minimo para o que precisa comprar.', input_schema: { type: 'object', properties: { somente_abaixo_minimo: { type: 'boolean' }, limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.materiaisLista(empresaId, input),
      },
      {
        areas: ['estoque'],
        def: { name: 'consultar_estoque_produtos', description: 'Saldo de PRODUTO ACABADO por produto e tamanho (entradas, saídas, saldo, mínimo, localização). Use somente_abaixo_minimo para o que está faltando. Ex.: "quanto tenho da camisa polo?".', input_schema: { type: 'object', properties: { busca: { type: 'string' }, somente_abaixo_minimo: { type: 'boolean' } } } },
        run: (empresaId, input) => this.estoqueProdutos(empresaId, input),
      },
      {
        areas: ['estoque'],
        def: { name: 'consultar_retalhos', description: 'Retalhos de tecido em estoque (ainda não reciclados): descrição, cor, peso em kg, localização e origem. Retorna o peso total. Ex.: "quantos kg de retalho eu tenho?".', input_schema: { type: 'object', properties: { busca: { type: 'string' } } } },
        run: (empresaId, input) => this.retalhosLista(empresaId, input),
      },
      {
        areas: ['producao', 'estoque'],
        def: { name: 'consultar_kits', description: 'Kits de corte / rastreabilidade: código, cliente, modelo, cor, tamanho, peças, status (em_corte, aguardando_expedicao, em_faccao, retornado, em_conferencia, finalizado) e facção. Filtre por status. Ex.: "kits em facção", "status do kit X".', input_schema: { type: 'object', properties: { status: { type: 'string', enum: ['criado', 'em_corte', 'aguardando_expedicao', 'em_faccao', 'retornado', 'em_conferencia', 'finalizado'] }, busca: { type: 'string' } } } },
        run: (empresaId, input) => this.kitsLista(empresaId, input),
      },
      {
        areas: ['rh'],
        def: { name: 'consultar_rh', description: 'RH: folha do mês por funcionário (dias, faltas, horas trabalhadas, HORAS EXTRAS, valor das extras e total) + totais. Informe o mês AAAA-MM (padrão: mês atual). Ex.: "horas extras do mês", "folha de setembro".', input_schema: { type: 'object', properties: { mes: { type: 'string', description: 'AAAA-MM (opcional; padrão mês atual).' } } } },
        run: (empresaId, input) => this.rhResumo(empresaId, input, ehLoginDoDono(user.usuario)),
      },
      {
        areas: ['producao', 'pcp'],
        def: { name: 'consultar_producao', description: 'Ordens de produção (OP): número, PEDIDO e cliente, produto e cor, quantidade, grade por tamanho, cortado, etiquetado/concluído, o que FALTA por tamanho, onde cada tamanho está (fase), status, progresso %, prioridade e previsão. Para uma OP ou um pedido específico use busca (ex.: "OP-0226", "226", "PV169") — sem busca vêm só as mais recentes.', input_schema: { type: 'object', properties: { busca: { type: 'string', description: 'Número da OP (OP-0226 ou 226) ou do pedido (PV169).' }, status: { type: 'string', enum: ['aguardando_material', 'a_iniciar', 'em_corte', 'em_producao', 'em_faccao', 'concluido'] }, limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.producaoLista(empresaId, input),
      },
      {
        areas: ['piloto'],
        def: { name: 'consultar_pilotos', description: 'Peças-piloto: código, pedido, status, tentativa e se está liberada para produção.', input_schema: { type: 'object', properties: { limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.pilotosLista(empresaId, input),
      },
      {
        areas: ['compras'],
        def: { name: 'consultar_ordens_compra', description: 'Ordens de compra: número, material, quantidade, valor, fornecedor e status.', input_schema: { type: 'object', properties: { limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.comprasLista(empresaId, input),
      },
      {
        areas: ['expedicao'],
        def: { name: 'consultar_expedicoes', description: 'Expedições/envios: número, status, NF, transportadora, peças, volumes e data.', input_schema: { type: 'object', properties: { limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.expedicoesLista(empresaId, input),
      },
      {
        areas: ['comissoes'],
        def: { name: 'consultar_comissoes', description: 'Comissões por venda: vendedor, valor da venda, comissão e status de pagamento. Inclui total a pagar.', input_schema: { type: 'object', properties: { limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.comissoesLista(empresaId, input),
      },
      {
        areas: ['expedicao', 'receber'],
        def: { name: 'consultar_notas_fiscais', description: 'Notas fiscais emitidas: número, série, status, valor, provedor e data.', input_schema: { type: 'object', properties: { limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.notasLista(empresaId, input),
      },
      {
        areas: ['receber'],
        def: { name: 'listar_titulos_receber', description: 'Contas a receber em aberto (vencimento, valor, pago, saldo, vencido) + total.', input_schema: { type: 'object', properties: { somente_vencidos: { type: 'boolean' }, limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.titulos('receber', empresaId, input),
      },
      {
        areas: ['pagar'],
        def: { name: 'listar_titulos_pagar', description: 'Contas a pagar em aberto (categoria, vencimento, valor, pago, saldo, vencido) + total.', input_schema: { type: 'object', properties: { somente_vencidos: { type: 'boolean' }, limite: { type: 'integer' } } } },
        run: (empresaId, input) => this.titulos('pagar', empresaId, input),
      },
      {
        areas: ['pagar', 'fluxo', 'receber'],
        def: { name: 'consultar_contas_bancarias', description: 'Dados bancários das empresas/CNPJs do grupo: banco, agência, conta, tipo, chave PIX e apelido, por empresa. Use quando perguntarem a conta/banco/agência/PIX de uma empresa (ex.: "qual a conta da HC Quality?").', input_schema: { type: 'object', properties: { empresa: { type: 'string', description: 'Filtra por nome/CNPJ da empresa (opcional).' } } } },
        run: (empresaId, input) => this.contasBancarias(empresaId, input),
      },

      // ===== AÇÕES (propostas — confirmadas pelo usuário) =====
      acao(
        'criar_cliente',
        { name: 'criar_cliente', description: 'Cadastra um cliente NOVO (procure antes com listar_clientes — se já existir, o cadastro é recusado e devolve o id). Requer o nome; mande TUDO o que tiver da foto/mensagem: CNPJ/CPF, endereço (logradouro, número, bairro, cidade, UF, CEP), telefone, e-mail, contato. Com CNPJ ou CEP o ERP completa sozinho o resto do endereço fiscal.', input_schema: { type: 'object', properties: { nome: { type: 'string' }, fantasia: { type: 'string' }, cnpjCpf: { type: 'string' }, logradouro: { type: 'string' }, numero: { type: 'string' }, bairro: { type: 'string' }, municipio: { type: 'string' }, uf: { type: 'string' }, cep: { type: 'string' }, cidadeUf: { type: 'string' }, contato: { type: 'string' }, segmento: { type: 'string' }, telefone: { type: 'string' }, email: { type: 'string' } }, required: ['nome'] } },
        async (empresaId, input) => {
          const nome = String(input.nome ?? '').trim();
          if (!nome) throw new BadRequestException('Informe o nome do cliente.');
          // Não duplica: mesmo CNPJ/CPF ou mesmo nome = já é cliente.
          const doc = String(input.cnpjCpf ?? '').replace(/\D/g, '');
          const todos = await this.prisma.cliente.findMany({ where: { empresaId }, select: { id: true, nome: true, cnpjCpf: true } });
          const igual = todos.find((c) => (doc.length >= 11 && String(c.cnpjCpf ?? '').replace(/\D/g, '') === doc) || normTxt(c.nome) === normTxt(nome));
          if (igual) throw new BadRequestException(`Cliente já cadastrado: #${igual.id} ${igual.nome}. Use o id ${igual.id} no orçamento (não cadastre de novo).`);
          const txt = (v: unknown) => (String(v ?? '').trim() || undefined);
          const municipio = txt(input.municipio);
          const uf = txt(input.uf)?.toUpperCase();
          const dados = {
            nome, fantasia: txt(input.fantasia), cnpjCpf: txt(input.cnpjCpf), contato: txt(input.contato), segmento: txt(input.segmento), telefone: txt(input.telefone), email: txt(input.email),
            logradouro: txt(input.logradouro), numeroEndereco: txt(input.numero), bairro: txt(input.bairro), municipio, uf, cep: txt(input.cep)?.replace(/\D/g, ''),
            cidadeUf: txt(input.cidadeUf) ?? (municipio ? [municipio, uf].filter(Boolean).join('/') : undefined),
          };
          return { dados, descricao: `Cadastrar cliente "${nome}"${dados.cidadeUf ? ' (' + dados.cidadeUf + ')' : ''}` };
        },
      ),
      acao(
        'criar_orcamento',
        { name: 'criar_orcamento', description: 'Cria um orçamento. Cliente = id (de listar_clientes) ou nome/CNPJ. Cada item: produtoId OU codigo do produto (PRD-CAL-0007) — o preço do cadastro é usado se valorUnit não vier — ou descrição livre com valorUnit (peça nova). Tamanhos: grade {"M":3} (a quantidade vira a soma). Opcional: cor, prazo de entrega.', input_schema: { type: 'object', properties: { cliente: { type: 'string', description: 'Id do cliente (preferível) ou nome/CNPJ.' }, itens: { type: 'array', items: { type: 'object', properties: { produtoId: { type: 'integer' }, codigo: { type: 'string', description: 'Código do produto (ex.: PRD-CAL-0007).' }, descricao: { type: 'string' }, cor: { type: 'string' }, grade: { type: 'object', description: 'Quantidade por tamanho, ex.: {"P":2,"M":3}.', additionalProperties: { type: 'integer' } }, quantidade: { type: 'integer' }, valorUnit: { type: 'number', description: 'Preço unitário. Omitir = preço do cadastro do produto.' } } } }, prazoEntrega: { type: 'string', description: 'Prazo de entrega no formato AAAA-MM-DD (opcional).' }, formaPagamento: { type: 'string' }, obs: { type: 'string' }, a_vista_confirmado: { type: 'boolean', description: 'Cliente com RESTRIÇÃO de crédito e pagamento À VISTA: true depois que a pessoa concordou em seguir à vista (qualquer "sim", "pode", "ok", "confirmo"). Pergunte UMA vez; com o sim, chame de novo com true — não peça palavra exata nem chame outro colega. A PRAZO com restrição só o admin libera no ERP.' } }, required: ['cliente', 'itens'] } },
        async (empresaId, input) => {
          const { id: clienteId, nome } = await this.resolverCliente(empresaId, input.cliente);
          const itensIn = Array.isArray(input.itens) ? (input.itens as Record<string, unknown>[]) : [];
          if (!itensIn.length) throw new BadRequestException('Informe ao menos um item.');
          const itens = [];
          for (const it of itensIn) {
            let produtoId = it.produtoId ? Number(it.produtoId) : undefined;
            let precoCadastro: number | null = null;
            let corCadastro: string | null = null;
            if (!produtoId && it.codigo) {
              const p = await this.resolverProdutoPorCodigo(empresaId, it.codigo);
              produtoId = p!.id;
              precoCadastro = p!.precoBase ? num(p!.precoBase) : null;
              corCadastro = p!.cor ?? null;
            } else if (produtoId) {
              const p = await this.prisma.produto.findFirst({ where: { id: produtoId, empresaId }, select: { precoBase: true, cor: true } });
              if (!p) throw new NotFoundException(`Produto ${produtoId} não encontrado.`);
              precoCadastro = p.precoBase ? num(p.precoBase) : null;
              corCadastro = p.cor ?? null;
            }
            const grade = it.grade && typeof it.grade === 'object' ? (it.grade as Record<string, number>) : undefined;
            const somaGrade = grade ? Object.values(grade).reduce((s, q) => s + (Math.round(Number(q)) > 0 ? Math.round(Number(q)) : 0), 0) : 0;
            const quantidade = somaGrade || Number(it.quantidade);
            const valorUnit = it.valorUnit != null && it.valorUnit !== '' ? Number(it.valorUnit) : (precoCadastro ?? NaN);
            if (!it.descricao && !produtoId) throw new BadRequestException('Cada item precisa de produtoId/código ou de descrição.');
            if (!(quantidade >= 1)) throw new BadRequestException('Quantidade de item deve ser ao menos 1.');
            if (!(valorUnit > 0)) throw new BadRequestException(produtoId ? 'O produto não tem preço no cadastro: informe valorUnit.' : 'Valor unitário deve ser positivo.');
            const cor = String(it.cor ?? '').trim() || corCadastro || undefined;
            itens.push({ produtoId, descricao: it.descricao as string | undefined, quantidade, valorUnit, ...(cor ? { cor } : {}), ...(somaGrade ? { grade } : {}) });
          }
          const total = itens.reduce((s, it) => s + it.quantidade * it.valorUnit, 0);
          const prazo = input.prazoEntrega ? String(input.prazoEntrega) : undefined;
          const dados = { clienteId, itens, prazoEntrega: prazo, formaPagamento: input.formaPagamento, obs: input.obs, ...(input.a_vista_confirmado === true ? { creditoAVistaConfirmado: true } : {}) };
          return { dados, descricao: `Criar orçamento para ${nome} — ${itens.length} item(ns), total R$ ${total.toFixed(2)}${prazo ? ' · entrega ' + prazo.split('-').reverse().join('/') : ''}` };
        },
      ),
      acao(
        'aprovar_pedido',
        { name: 'aprovar_pedido', description: 'PROPÕE aprovar um orçamento (vira pedido). Informe o número (PV01) ou o id.', input_schema: { type: 'object', properties: { pedido: { type: 'string' } }, required: ['pedido'] } },
        async (empresaId, input) => {
          const p = await this.resolverPedido(empresaId, input.pedido);
          return { dados: { pedidoId: p.id }, descricao: `Aprovar o orçamento ${p.numero} (cliente ${p.cliente?.nome ?? '—'})` };
        },
      ),
      acao(
        'gerar_op',
        { name: 'gerar_op', description: 'PROPÕE gerar a Ordem de Produção de um pedido (dispara a automação de material/OP). Informe o número (PV01) ou o id.', input_schema: { type: 'object', properties: { pedido: { type: 'string' } }, required: ['pedido'] } },
        async (empresaId, input) => {
          const p = await this.resolverPedido(empresaId, input.pedido);
          return { dados: { pedidoId: p.id }, descricao: `Gerar Ordem de Produção do pedido ${p.numero}` };
        },
      ),
    ];
  }

  // ===== Resolvedores =====
  private async resolverCliente(empresaId: number, ref: unknown) {
    const txt = String(ref ?? '').trim();
    if (!txt) throw new BadRequestException('Informe o cliente.');
    if (/^\d+$/.test(txt)) {
      const c = await this.prisma.cliente.findUnique({ where: { id: Number(txt) } });
      if (c && c.empresaId === empresaId) return { id: c.id, nome: c.nome };
    }
    const todos = await this.prisma.cliente.findMany({
      where: { empresaId },
      select: { id: true, nome: true, fantasia: true, cnpjCpf: true, cidadeUf: true, municipio: true },
    });
    const achados = buscarClientes(todos, txt, 12);
    if (!achados.length) throw new NotFoundException(`Cliente "${txt}" não encontrado (procurei nome, fantasia, CNPJ/CPF e cidade). Se for cliente novo, cadastre com criar_cliente.`);
    // Nome igual / documento igual = esse. Vários parecidos (ex.: 11 unidades da
    // CONSIGAZ) NÃO pode pegar o primeiro: o pedido ia para a unidade errada.
    const exato = achados.filter((c) => normTxt(c.nome) === normTxt(txt) || normTxt(c.fantasia) === normTxt(txt) || (normCod(c.cnpjCpf) && normCod(c.cnpjCpf) === normCod(txt)));
    if (exato.length === 1) return exato[0];
    if (achados.length === 1) return achados[0];
    throw new BadRequestException(
      `Há ${achados.length} clientes parecidos com "${txt}": ${achados.map((c) => `#${c.id} ${c.fantasia || c.nome}${c.cidadeUf ? ' (' + c.cidadeUf + ')' : ''}`).join('; ')}. Use o id (#) do certo — pela cidade/unidade do pedido; se não der para saber, pergunte UMA vez.`,
    );
  }

  /** Item de orçamento por código de produto (ex.: PRD-CAL-0007): vira produtoId + preço do cadastro. */
  private async resolverProdutoPorCodigo(empresaId: number, codigo: unknown) {
    const txt = String(codigo ?? '').trim();
    if (!txt) return null;
    const todos = await this.prisma.produto.findMany({
      where: { empresaId },
      select: { id: true, codigo: true, referencia: true, descricao: true, cor: true, precoBase: true },
    });
    const [melhor] = buscarProdutos(todos, txt, 1);
    if (!melhor || ![normCod(melhor.codigo), normCod(melhor.referencia)].some((c) => c && (c === normCod(txt) || c.endsWith(normCod(txt))))) {
      throw new NotFoundException(`Produto "${txt}" não encontrado pelo código. Procure com listar_produtos (aceita nome sem acento) e use o produtoId.`);
    }
    return melhor;
  }

  private async resolverPedido(empresaId: number, ref: unknown) {
    const txt = String(ref ?? '').trim();
    if (!txt) throw new BadRequestException('Informe o pedido.');
    const pedido = /^\d+$/.test(txt)
      ? await this.prisma.pedido.findUnique({ where: { id: Number(txt) }, include: { cliente: { select: { nome: true } } } })
      : await this.prisma.pedido.findUnique({ where: { numero: txt }, include: { cliente: { select: { nome: true } } } });
    if (!pedido || pedido.empresaId !== empresaId) throw new NotFoundException(`Pedido "${txt}" não encontrado.`);
    return pedido;
  }

  // ===== Consultas (leitura) =====
  /** `verDinheiro` false: devolve só a leitura operacional. O assistente é um
   *  caminho de leitura como qualquer outro — se o número não pode aparecer na
   *  tela, também não pode sair daqui numa conversa. */
  private async dashboard(empresaId: number, verDinheiro: boolean) {
    const [pedidos, ops, receber, materiais] = await Promise.all([
      this.prisma.pedido.groupBy({ by: ['etapa'], where: { empresaId }, _count: { _all: true } }),
      this.prisma.oP.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.contaReceber.findMany({ where: { empresaId, status: { not: 'pago' } }, select: { valor: true, pago: true, vencimento: true, antecipadoEm: true } }),
      this.prisma.material.findMany({ where: { empresaId }, select: { codigo: true, descricao: true, saldo: true, minimo: true, unidade: true } }),
    ]);
    const hoje = new Date();
    // Duplicata descontada já virou caixa (paga à instituição): fora do total.
    const receberAberto = receber.filter((c) => !c.antecipadoEm).reduce((s, c) => s + (num(c.valor) - num(c.pago)), 0);
    const antecipado = resumoAntecipados(receber);
    const abaixoMinimo = materiais.filter((m) => num(m.saldo) < num(m.minimo)).map((m) => ({ codigo: m.codigo, descricao: m.descricao, saldo: num(m.saldo), minimo: num(m.minimo), unidade: m.unidade }));
    return {
      pedidos_por_etapa: Object.fromEntries(pedidos.map((p) => [p.etapa, p._count._all])),
      ordens_producao_por_status: Object.fromEntries(ops.map((o) => [o.status, o._count._all])),
      ...(verDinheiro
        ? {
            contas_a_receber_em_aberto: Number(receberAberto.toFixed(2)),
            titulos_a_receber_vencidos: receber.filter((c) => !c.antecipadoEm && c.vencimento < hoje).length,
            ...(antecipado.qtd ? { a_receber_ja_antecipado: antecipado } : {}),
          }
        : {}),
      materiais_abaixo_do_minimo: abaixoMinimo,
    };
  }

  private async pedidosLista(empresaId: number, input: Record<string, unknown>) {
    const etapa = input.etapa as string | undefined;
    const registros = await this.prisma.pedido.findMany({
      where: { empresaId, ...(etapa ? { etapa: etapa as never } : {}) },
      include: { cliente: { select: { nome: true } } },
      orderBy: { id: 'desc' },
      take: clampLimite(input.limite),
    });
    return registros.map((p) => ({ numero: p.numero, cliente: p.cliente?.nome, valor_total: num(p.valorTotal), status: p.status, etapa: p.etapa, data: p.data.toISOString().slice(0, 10) }));
  }

  private async detalharPedido(empresaId: number, input: Record<string, unknown>) {
    const p = await this.prisma.pedido.findFirst({
      where: /^\d+$/.test(String(input.pedido ?? '')) ? { id: Number(input.pedido), empresaId } : { numero: String(input.pedido ?? ''), empresaId },
      include: { cliente: { select: { nome: true } }, itens: true, ops: { orderBy: { id: 'asc' } } },
    });
    if (!p) throw new NotFoundException(`Pedido "${input.pedido}" não encontrado.`);
    const prodIds = [...new Set(p.ops.map((o) => o.produtoId).filter((x): x is number => !!x))];
    const prods = prodIds.length ? await this.prisma.produto.findMany({ where: { id: { in: prodIds } }, select: { id: true, codigo: true, descricao: true } }) : [];
    const pm = new Map(prods.map((x) => [x.id, x]));
    return {
      numero: p.numero,
      cliente: p.cliente?.nome,
      status: p.status,
      etapa: p.etapa,
      forma_pagamento: p.formaPagamento,
      observacoes: p.obs,
      valor_total: num(p.valorTotal),
      itens: p.itens.map((it) => ({ descricao: it.descricao, quantidade: it.quantidade, valor_unit: num(it.valorUnit), subtotal: Number((num(it.valorUnit) * it.quantidade).toFixed(2)) })),
      ops: p.ops.map((o) => resumoOp({ ...o, pedido: null }, o.produtoId ? pm.get(o.produtoId) : undefined)),
    };
  }

  private async clientesLista(empresaId: number, input: Record<string, unknown>) {
    const busca = (input.busca as string | undefined)?.trim();
    // Busca na memória (centenas de clientes): nome, fantasia, CNPJ/CPF e cidade,
    // sem acento — o "contains" do banco só via o nome e com acento exato.
    const todos = await this.prisma.cliente.findMany({
      where: { empresaId },
      orderBy: { nome: 'asc' },
      select: { id: true, nome: true, fantasia: true, cnpjCpf: true, cidadeUf: true, municipio: true, uf: true, logradouro: true, numeroEndereco: true, cep: true, segmento: true },
    });
    return buscarClientes(todos, busca, clampLimite(input.limite)).map((c) => ({
      id: c.id, nome: c.nome, fantasia: c.fantasia, cnpj_cpf: c.cnpjCpf, cidade_uf: c.cidadeUf || [c.municipio, c.uf].filter(Boolean).join('/'), segmento: c.segmento,
      endereco_cadastrado: !!(c.logradouro && c.cep),
    }));
  }

  private async produtosLista(empresaId: number, input: Record<string, unknown>) {
    const busca = (input.busca as string | undefined)?.trim();
    const todos = await this.prisma.produto.findMany({
      where: { empresaId },
      orderBy: { codigo: 'asc' },
      select: { id: true, codigo: true, referencia: true, categoria: true, descricao: true, cor: true, grade: true, marca: true, clienteGrupo: true, precoBase: true, precoEspecial: true, tamsEspeciais: true },
    });
    return buscarProdutos(todos, busca, clampLimite(input.limite)).map((p) => ({
      produtoId: p.id, codigo: p.codigo, referencia: p.referencia, categoria: p.categoria, descricao: p.descricao, cor: p.cor, grade: p.grade,
      cliente_grupo: p.clienteGrupo, preco_base: p.precoBase ? num(p.precoBase) : null,
      ...(p.precoEspecial ? { preco_especial: num(p.precoEspecial), tamanhos_preco_especial: p.tamsEspeciais } : {}),
    }));
  }

  private async materiaisLista(empresaId: number, input: Record<string, unknown>) {
    const registros = await this.prisma.material.findMany({ where: { empresaId }, orderBy: { codigo: 'asc' }, take: clampLimite(input.limite, 30), select: { codigo: true, descricao: true, saldo: true, minimo: true, unidade: true } });
    const lista = registros.map((m) => ({ codigo: m.codigo, descricao: m.descricao, saldo: num(m.saldo), minimo: num(m.minimo), unidade: m.unidade, abaixo_do_minimo: num(m.saldo) < num(m.minimo) }));
    return input.somente_abaixo_minimo ? lista.filter((m) => m.abaixo_do_minimo) : lista;
  }

  private async producaoLista(empresaId: number, input: Record<string, unknown>) {
    const status = input.status as string | undefined;
    // Sem busca vinham só as 30 últimas: a OP-0226 do PV169 "não existia" para a Paty.
    const busca = String(input.busca ?? '').trim();
    const filtroBusca = filtroOpPorBusca(busca);
    const registros = await this.prisma.oP.findMany({
      where: { AND: [{ OR: [{ empresaId }, { pedido: { empresaId } }] }, ...(status ? [{ status: status as never }] : []), ...(filtroBusca ? [filtroBusca] : [])] },
      orderBy: { id: 'desc' },
      take: clampLimite(input.limite, busca ? 50 : 30),
      include: { pedido: { select: { numero: true, cliente: { select: { nome: true, fantasia: true } } } } },
    });
    const prodIds = [...new Set(registros.map((o) => o.produtoId).filter((x): x is number => !!x))];
    const produtos = prodIds.length ? await this.prisma.produto.findMany({ where: { id: { in: prodIds } }, select: { id: true, codigo: true, descricao: true } }) : [];
    const prod = new Map(produtos.map((p) => [p.id, p]));
    const lista = registros.map((o) => resumoOp(o, o.produtoId ? prod.get(o.produtoId) : undefined));
    if (busca && !lista.length) return { encontradas: 0, aviso: `Nenhuma OP para "${busca}". Confira o número (OP-0226) ou o pedido (PV169).` };
    return busca ? { encontradas: lista.length, ops: lista } : lista;
  }

  private async pilotosLista(empresaId: number, input: Record<string, unknown>) {
    const registros = await this.prisma.piloto.findMany({ orderBy: { id: 'desc' }, take: clampLimite(input.limite, 30), include: { pedido: { select: { numero: true } } } });
    return registros.map((p) => ({ codigo: p.codigo, pedido: p.pedido?.numero, status: p.status, tentativa: p.tentativa, liberado: p.liberado }));
  }

  private async comprasLista(empresaId: number, input: Record<string, unknown>) {
    const registros = await this.prisma.ordemCompra.findMany({ orderBy: { id: 'desc' }, take: clampLimite(input.limite, 30), include: { fornecedor: { select: { nome: true } } } });
    return registros.map((o) => ({ numero: o.numero, material: o.descricao, quantidade: num(o.quantidade), unidade: o.unidade, valor: num(o.valor), fornecedor: o.fornecedor?.nome, status: o.status }));
  }

  private async expedicoesLista(empresaId: number, input: Record<string, unknown>) {
    const registros = await this.prisma.expedicao.findMany({ orderBy: { id: 'desc' }, take: clampLimite(input.limite, 30), select: { numero: true, status: true, nf: true, transportadora: true, rastreio: true, pecas: true, volumes: true, data: true } });
    return registros.map((e) => ({ numero: e.numero, status: e.status, nf: e.nf, transportadora: e.transportadora, rastreio: e.rastreio, pecas: e.pecas, volumes: e.volumes, data: e.data.toISOString().slice(0, 10) }));
  }

  private async comissoesLista(empresaId: number, input: Record<string, unknown>) {
    const registros = await this.prisma.comissao.findMany({ where: { empresaId }, orderBy: { id: 'desc' }, take: clampLimite(input.limite, 30) });
    const lista = registros.map((c) => ({ vendedor: c.vendedor, valor_venda: num(c.valorVenda), comissao: num(c.comissao), status: c.statusPgto }));
    const totalApagar = lista.filter((c) => c.status !== 'Pago').reduce((s, c) => s + c.comissao, 0);
    return { total_comissao_a_pagar: Number(totalApagar.toFixed(2)), quantidade: lista.length, comissoes: lista };
  }

  private async notasLista(empresaId: number, input: Record<string, unknown>) {
    const registros = await this.prisma.notaFiscal.findMany({ where: { empresaId }, orderBy: { id: 'desc' }, take: clampLimite(input.limite, 30), select: { numero: true, serie: true, status: true, valor: true, provedor: true, emitidaEm: true } });
    return registros.map((n) => ({ numero: n.numero, serie: n.serie, status: n.status, valor: num(n.valor), provedor: n.provedor, data: n.emitidaEm.toISOString().slice(0, 10) }));
  }

  private async contasBancarias(empresaId: number, input: Record<string, unknown> = {}) {
    const filtro = String(input?.empresa ?? '').trim().toLowerCase();
    const filiais = await this.prisma.filial.findMany({
      where: { empresaId },
      select: {
        nome: true,
        cnpj: true,
        matriz: true,
        contasBancarias: {
          where: { ativa: true },
          orderBy: [{ principal: 'desc' }, { id: 'asc' }],
          select: { banco: true, agencia: true, conta: true, tipo: true, pixChave: true, apelido: true, principal: true },
        },
      },
      orderBy: [{ matriz: 'desc' }, { id: 'asc' }],
    });
    const contas = filiais
      .filter((f) => !filtro || (f.nome || '').toLowerCase().includes(filtro) || (f.cnpj || '').replace(/\D/g, '').includes(filtro.replace(/\D/g, '')))
      .flatMap((f) =>
        f.contasBancarias.map((c) => ({
          empresa: f.nome,
          cnpj: f.cnpj,
          banco: c.banco,
          agencia: c.agencia,
          conta: c.conta,
          tipo: c.tipo,
          pix: c.pixChave,
          apelido: c.apelido,
          principal: c.principal,
        })),
      );
    return { total: contas.length, contas };
  }

  private async contratosLista(empresaId: number, input: Record<string, unknown> = {}) {
    const busca = String(input?.cliente ?? input?.busca ?? '').trim().toLowerCase();
    const contratos = await this.prisma.contrato.findMany({
      where: { empresaId, ...(input?.somente_ativos ? { ativo: true } : {}) },
      include: {
        cliente: { select: { nome: true, cnpjCpf: true } },
        filial: { select: { nome: true } },
        itens: { select: { descricao: true, preco: true, unidade: true } },
      },
      orderBy: [{ ativo: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    const lista = contratos
      .filter((c) => !busca || (c.cliente?.nome ?? '').toLowerCase().includes(busca) || (c.vendedor ?? '').toLowerCase().includes(busca))
      .map((c) => ({
        cliente: c.cliente?.nome,
        cnpj: c.cliente?.cnpjCpf,
        vendedor: c.vendedor,
        empresaEmissora: c.filial?.nome,
        numero: c.numero,
        formaPagamento: c.formaPagamento,
        condicaoPagamento: c.condicaoPagamento,
        prazoEntrega: c.prazoEntrega,
        ativo: c.ativo,
        itens: c.itens.map((i) => ({ produto: i.descricao, preco: num(i.preco), unidade: i.unidade })),
      }));
    return { total: lista.length, contratos: lista };
  }

  private async leadsLista(empresaId: number, input: Record<string, unknown> = {}, user?: AuthUser) {
    const where: Record<string, unknown> = { empresaId };
    if (user && user.acesso === 'vendedor') where.vendedorId = user.sub; // vendedor vê só a carteira dele
    const etapa = String(input?.etapa ?? '').trim();
    if (etapa) where.etapa = etapa;
    const busca = String(input?.busca ?? '').trim().toLowerCase();
    const leads = await this.prisma.lead.findMany({
      where: where as never,
      orderBy: { atualizadoEm: 'desc' },
      take: 60,
      select: { nome: true, empresa: true, etapa: true, valorEstimado: true, vendedorNome: true, proximaAcao: true, proximaAcaoEm: true, telefone: true, cidadeUf: true },
    });
    const lista = leads
      .filter((l) => !busca || (l.nome ?? '').toLowerCase().includes(busca) || (l.empresa ?? '').toLowerCase().includes(busca))
      .map((l) => ({
        nome: l.nome,
        empresa: l.empresa,
        etapa: l.etapa,
        valorEstimado: num(l.valorEstimado),
        vendedor: l.vendedorNome,
        proximaAcao: l.proximaAcao,
        proximaAcaoEm: l.proximaAcaoEm ? String(l.proximaAcaoEm).slice(0, 10) : null,
        telefone: l.telefone,
        cidade: l.cidadeUf,
      }));
    return { total: lista.length, leads: lista };
  }

  private async estoqueProdutos(empresaId: number, input: Record<string, unknown> = {}) {
    const busca = String(input?.busca ?? '').trim().toLowerCase();
    const linhas = await this.prisma.estoque.findMany({
      where: { produto: { empresaId } },
      include: { produto: { select: { codigo: true, descricao: true, cor: true } } },
      orderBy: { produtoId: 'asc' },
    });
    let itens = linhas
      .map((e) => {
        const saldo = (e.entradas || 0) - (e.saidas || 0);
        return { codigo: e.produto?.codigo, produto: e.produto?.descricao, cor: e.produto?.cor, tamanho: e.tamanho, saldo, minimo: e.minimo, localizacao: e.localizacao, abaixoMinimo: saldo < (e.minimo || 0) };
      })
      .filter((i) => !busca || `${i.codigo ?? ''} ${i.produto ?? ''} ${i.cor ?? ''}`.toLowerCase().includes(busca));
    if (input?.somente_abaixo_minimo) itens = itens.filter((i) => i.abaixoMinimo);
    const totalPecas = itens.reduce((s, i) => s + Math.max(0, i.saldo), 0);
    return { total: itens.length, totalPecas, itens: itens.slice(0, 120) };
  }

  private async retalhosLista(empresaId: number, input: Record<string, unknown> = {}) {
    const busca = String(input?.busca ?? '').trim().toLowerCase();
    const retalhos = await this.prisma.retalho.findMany({
      where: { empresaId, reciclado: false },
      orderBy: { criadoEm: 'desc' },
      take: 120,
    });
    const lista = retalhos
      .filter((r) => !busca || `${r.descricao} ${r.cor ?? ''} ${r.composicao ?? ''}`.toLowerCase().includes(busca))
      .map((r) => ({ descricao: r.descricao, cor: r.cor, composicao: r.composicao, pesoKg: num(r.pesoKg), localizacao: r.localizacao, origem: r.origem }));
    const pesoTotalKg = Number(lista.reduce((s, r) => s + r.pesoKg, 0).toFixed(3));
    return { total: lista.length, pesoTotalKg, retalhos: lista };
  }

  private async kitsLista(empresaId: number, input: Record<string, unknown> = {}) {
    const status = String(input?.status ?? '').trim();
    const busca = String(input?.busca ?? '').trim().toLowerCase();
    const kits = await this.prisma.kit.findMany({
      where: { empresaId, ...(status ? { status } : {}) },
      orderBy: { id: 'desc' },
      take: 120,
      select: { codigo: true, clienteNome: true, modelo: true, cor: true, tamanho: true, pecasTotal: true, status: true, faccaoNome: true, remessaNfNumero: true, retornoNfNumero: true },
    });
    const porStatus: Record<string, number> = {};
    for (const k of kits) porStatus[k.status] = (porStatus[k.status] || 0) + 1;
    const lista = kits
      .filter((k) => !busca || `${k.codigo} ${k.clienteNome ?? ''} ${k.modelo ?? ''}`.toLowerCase().includes(busca))
      .map((k) => ({ codigo: k.codigo, cliente: k.clienteNome, modelo: k.modelo, cor: k.cor, tamanho: k.tamanho, pecas: k.pecasTotal, status: k.status, faccao: k.faccaoNome, nfRemessa: k.remessaNfNumero, nfRetorno: k.retornoNfNumero }));
    return { total: lista.length, porStatus, kits: lista.slice(0, 60) };
  }

  private async rhResumo(empresaId: number, input: Record<string, unknown> = {}, verSalarios = false) {
    const agora = new Date();
    const mes = String(input?.mes ?? '').trim() || `${agora.getUTCFullYear()}-${String(agora.getUTCMonth() + 1).padStart(2, '0')}`;
    try {
      return await this.rh.resumoMes(empresaId, mes, verSalarios);
    } catch (e) {
      return { erro: e instanceof Error ? e.message : 'Não foi possível montar a folha do mês.' };
    }
  }

  private async titulos(tipo: 'receber' | 'pagar', empresaId: number, input: Record<string, unknown>) {
    const hoje = new Date();
    const registros =
      tipo === 'receber'
        ? await this.prisma.contaReceber.findMany({ where: { empresaId, status: { not: 'pago' } }, orderBy: { vencimento: 'asc' }, take: clampLimite(input.limite, 30), select: { vencimento: true, valor: true, pago: true, status: true, antecipadoEm: true, antecipacao: true } })
        : await this.prisma.contaPagar.findMany({ where: { empresaId, status: { not: 'pago' } }, orderBy: { vencimento: 'asc' }, take: clampLimite(input.limite, 30), select: { vencimento: true, valor: true, pago: true, status: true, categoria: true } });
    const lista = registros.map((c) => {
      const saldo = num(c.valor) - num(c.pago);
      return {
        ...('categoria' in c ? { categoria: (c as { categoria: string }).categoria } : {}),
        vencimento: c.vencimento.toISOString().slice(0, 10),
        valor: num(c.valor),
        pago: num(c.pago),
        saldo: Number(saldo.toFixed(2)),
        status: c.status,
        vencido: c.vencimento < hoje,
        // Descontada: o dinheiro já entrou; o cliente paga à instituição.
        ...('antecipadoEm' in c && c.antecipadoEm
          ? { ja_antecipado: true, antecipado_em: (c as { antecipacao?: string | null }).antecipacao ?? 'instituição financeira', aviso: AVISO_ANTECIPADO }
          : {}),
      };
    });
    const filtrada = input.somente_vencidos ? lista.filter((c) => c.vencido) : lista;
    const caixa = filtrada.filter((c) => !('ja_antecipado' in c));
    const descontadas = filtrada.filter((c) => 'ja_antecipado' in c);
    return {
      total_em_aberto: Number(caixa.reduce((s, c) => s + c.saldo, 0).toFixed(2)),
      quantidade: caixa.length,
      ...(descontadas.length
        ? { ja_antecipado: { quantidade: descontadas.length, total: Number(descontadas.reduce((s, c) => s + c.saldo, 0).toFixed(2)), aviso: AVISO_ANTECIPADO } }
        : {}),
      titulos: filtrada,
    };
  }
}

type Grade = Record<string, number>;
function grade(j: unknown): Grade {
  const g: Grade = {};
  if (j && typeof j === 'object') for (const [k, v] of Object.entries(j as Record<string, unknown>)) { const n = Number(v) || 0; if (n) g[k] = n; }
  return g;
}

/** "OP-0226", "op 226", "226" → OP; "PV169", "pv 169" → pedido; número puro tenta os dois. */
export function filtroOpPorBusca(busca: string): Record<string, unknown> | null {
  const b = busca.trim();
  if (!b) return null;
  const pv = /^p\.?\s*v\.?\s*-?\s*(\d+(?:-\d+)?)$/i.exec(b);
  if (pv) return { pedido: { numero: { equals: 'PV' + pv[1], mode: 'insensitive' } } };
  const op = /^(?:o\.?\s*p\.?\s*-?\s*)?(\d+)$/i.exec(b);
  if (op) {
    const n = op[1];
    const numeros = [...new Set([`OP-${n.padStart(4, '0')}`, `OP-${n}`])];
    const soOp = /^o/i.test(b);
    return soOp ? { numero: { in: numeros } } : { OR: [{ numero: { in: numeros } }, { pedido: { numero: { equals: 'PV' + n, mode: 'insensitive' } } }] };
  }
  return { numero: { contains: b, mode: 'insensitive' } };
}

/** A OP como a tela mostra: grade, cortado, etiquetado, o que falta por tamanho e onde cada tamanho está. */
export function resumoOp(
  o: { numero: string; quantidade: number; status: string; progresso: number; prioridade: string; setorAtual: string | null; entregaPrev: Date | null; cor: string | null; gradeTamanhos: unknown; gradeCortada: unknown; quantidadeCortada: number | null; gradeConcluida: unknown; quantidadeConcluida: number; gradeFases: unknown; corteObs?: string | null; pedido?: { numero: string; cliente?: { nome: string; fantasia: string | null } | null } | null },
  produto?: { codigo: string; descricao: string },
) {
  const planejada = grade(o.gradeTamanhos);
  const cortada = grade(o.gradeCortada);
  const concluida = grade(o.gradeConcluida);
  const base = o.quantidadeCortada ? cortada : planejada;
  const faltam: Grade = {};
  for (const [t, q] of Object.entries(base)) { const f = q - (concluida[t] ?? 0); if (f > 0) faltam[t] = f; }
  const totalBase = o.quantidadeCortada || o.quantidade;
  const fases: Record<string, Grade> = {};
  if (o.gradeFases && typeof o.gradeFases === 'object') for (const [fase, g] of Object.entries(o.gradeFases as Record<string, unknown>)) { const gg = grade(g); if (Object.keys(gg).length) fases[fase] = gg; }
  return {
    numero: o.numero,
    pedido: o.pedido?.numero ?? null,
    cliente: o.pedido?.cliente ? (o.pedido.cliente.fantasia || o.pedido.cliente.nome) : null,
    produto: produto ? `${produto.codigo} — ${produto.descricao}` : null,
    cor: o.cor,
    quantidade: o.quantidade,
    grade_planejada: planejada,
    cortado: o.quantidadeCortada ?? null,
    grade_cortada: o.quantidadeCortada ? cortada : null,
    etiquetado_concluido: o.quantidadeConcluida,
    grade_etiquetada: concluida,
    faltam: Math.max(0, totalBase - o.quantidadeConcluida),
    faltam_por_tamanho: faltam,
    status: o.status,
    fase_atual: o.setorAtual,
    onde_esta_cada_tamanho: Object.keys(fases).length ? fases : null,
    progresso_pct: o.progresso,
    prioridade: o.prioridade,
    entrega_prevista: o.entregaPrev ? o.entregaPrev.toISOString().slice(0, 10) : null,
    obs_corte: o.corteObs ?? null,
  };
}
