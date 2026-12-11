import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ArquivosService } from '../arquivos/arquivos.service';
import { ComprovanteDto, CreateFuncionarioDto, FeriasDto, FeriasPeriodoDto, PontoBatchDto, PontoItemDto, RecessoDto, UpdateFuncionarioDto } from './dto/rh.dto';
import { DIAS_AVISO_FERIAS, periodoAPartirDe, periodosCalculados, situacaoDoPeriodo } from './ferias-controle.util';
import { diasTrabalhadosNoMes, feriadosNacionais, Periodo } from './dias-trabalhados.util';
import { ADICIONAL_HE, ADICIONAL_HE_DOMINGO_FERIADO, adicionalDaData, cargaSemanal, divisorMensal, jornadaDoDia } from './jornada.util';

@Injectable()
export class RhService {
  constructor(private readonly prisma: PrismaService, private readonly arquivos: ArquivosService) {}

  private parseData(s?: string): Date | null {
    if (!s) return null;
    const t = s.trim();
    // aceita AAAA-MM-DD e DD/MM/AAAA
    let iso = t;
    const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(t);
    if (br) iso = `${br[3]}-${br[2]}-${br[1]}`;
    const d = new Date(iso.length <= 10 ? `${iso}T00:00:00.000Z` : iso);
    return isNaN(d.getTime()) ? null : d;
  }

  /** "HH:MM" -> minutos do dia (aceita "8:00", "08:00", "0800"). */
  private minutos(hhmm?: string): number | null {
    if (!hhmm) return null;
    const t = hhmm.trim();
    if (!t) return null;
    let m = /^(\d{1,2}):(\d{2})$/.exec(t);
    if (!m) { const c = /^(\d{2})(\d{2})$/.exec(t); if (c) m = [t, c[1], c[2]] as unknown as RegExpExecArray; }
    if (!m) return null;
    const h = Number(m[1]), mi = Number(m[2]);
    if (h > 23 || mi > 59) return null;
    return h * 60 + mi;
  }

  /** A data é feriado nacional? (feriado municipal não está na lista) */
  private ehFeriado(data: Date): boolean {
    return feriadosNacionais(data.getUTCFullYear()).has(data.toISOString().slice(0, 10));
  }

  /** Calcula horas trabalhadas e extras a partir dos batimentos e da jornada DAQUELE dia. */
  private calcularHoras(
    p: { entrada?: string | null; saidaAlmoco?: string | null; voltaAlmoco?: string | null; saida?: string | null },
    jornadaDiaria: number,
  ): { horasTrabalhadas: number | null; horasExtras: number | null } {
    const ent = this.minutos(p.entrada ?? undefined);
    const sai = this.minutos(p.saida ?? undefined);
    if (ent == null || sai == null || sai <= ent) return { horasTrabalhadas: null, horasExtras: null };
    let trabalho = sai - ent;
    const sa = this.minutos(p.saidaAlmoco ?? undefined);
    const va = this.minutos(p.voltaAlmoco ?? undefined);
    if (sa != null && va != null && va > sa) trabalho -= va - sa;
    const horas = Math.max(0, trabalho) / 60;
    const extras = Math.max(0, horas - (jornadaDiaria || 0));
    return { horasTrabalhadas: Number(horas.toFixed(2)), horasExtras: Number(extras.toFixed(2)) };
  }

  // ===== Funcionários =====
  /**
   * Salário, VT, VR e adiantamento são só do dono (login admin/agente). O RH
   * também é aberto a financeiro e contabilidade (ponto, férias) — para eles
   * esses campos saem nulos e não podem ser gravados.
   */
  static readonly CAMPOS_DINHEIRO = ['salario', 'valeTransporte', 'valeRefeicao', 'valeTransporteDia', 'valeRefeicaoDia', 'adiantamento'] as const;

  private ocultarDinheiro<T extends object>(f: T, verDinheiro: boolean): T {
    if (verDinheiro) return f;
    const r = { ...f } as Record<string, unknown>;
    for (const k of RhService.CAMPOS_DINHEIRO) if (k in r) r[k] = null;
    return r as T;
  }

  async listar(empresaId: number, verDinheiro = true) {
    const fs = await this.prisma.funcionario.findMany({
      where: { empresaId },
      orderBy: [{ ativo: 'desc' }, { nome: 'asc' }],
      include: { _count: { select: { pontos: true, ferias: true, comprovantes: true } } },
    });
    return fs.map((f) => this.ocultarDinheiro(f, verDinheiro));
  }

  async obter(id: number, empresaId: number) {
    const f = await this.prisma.funcionario.findUnique({
      where: { id },
      include: { ferias: { orderBy: { inicio: 'desc' } } },
    });
    if (!f || f.empresaId !== empresaId) throw new NotFoundException(`Funcionário ${id} não encontrado.`);
    return f;
  }

  async obterVisivel(id: number, empresaId: number, verDinheiro: boolean) {
    return this.ocultarDinheiro(await this.obter(id, empresaId), verDinheiro);
  }

  async criar(dto: CreateFuncionarioDto, empresaId: number, verDinheiro = true) {
    const f = await this.prisma.funcionario.create({ data: this.dadosFuncionario(dto, empresaId, false, verDinheiro) });
    return this.ocultarDinheiro(f, verDinheiro);
  }

  async atualizar(id: number, dto: UpdateFuncionarioDto, empresaId: number, verDinheiro = true) {
    await this.obter(id, empresaId);
    const f = await this.prisma.funcionario.update({ where: { id }, data: this.dadosFuncionario(dto, empresaId, true, verDinheiro) });
    return this.ocultarDinheiro(f, verDinheiro);
  }

  private dadosFuncionario(dto: CreateFuncionarioDto, empresaId: number, parcial = false, verDinheiro = true) {
    const d: Prisma.FuncionarioUncheckedCreateInput = {
      empresaId,
      nome: dto.nome?.trim(),
      cpf: dto.cpf?.trim() || null,
      cargo: dto.cargo?.trim() || null,
      setor: dto.setor?.trim() || null,
      admissao: this.parseData(dto.admissao),
      demissao: this.parseData(dto.demissao),
      salario: dto.salario != null ? new Prisma.Decimal(dto.salario) : null,
      jornadaDiaria: dto.jornadaDiaria != null ? new Prisma.Decimal(dto.jornadaDiaria) : new Prisma.Decimal(8),
      jornadaSexta: dto.jornadaSexta != null ? new Prisma.Decimal(dto.jornadaSexta) : null,
      diasSemana: dto.diasSemana ?? 5,
      valeTransporte: dto.valeTransporte != null ? new Prisma.Decimal(dto.valeTransporte) : null,
      valeRefeicao: dto.valeRefeicao != null ? new Prisma.Decimal(dto.valeRefeicao) : null,
      valeTransporteDia: dto.valeTransporteDia != null ? new Prisma.Decimal(dto.valeTransporteDia) : null,
      valeRefeicaoDia: dto.valeRefeicaoDia != null ? new Prisma.Decimal(dto.valeRefeicaoDia) : null,
      adiantamento: dto.adiantamento != null ? new Prisma.Decimal(dto.adiantamento) : null,
      banco: dto.banco?.trim() || null,
      pixChave: dto.pixChave?.trim() || null,
      ativo: dto.ativo ?? true,
      obs: dto.obs?.trim() || null,
    };
    if (parcial) {
      // Em update, não sobrescreve jornada/dias/ativo com default quando não vieram.
      if (dto.jornadaDiaria == null) delete (d as Record<string, unknown>).jornadaDiaria;
      if (dto.jornadaSexta === undefined) delete (d as Record<string, unknown>).jornadaSexta; // null explícito limpa
      if (dto.diasSemana == null) delete (d as Record<string, unknown>).diasSemana;
      if (dto.ativo == null) delete (d as Record<string, unknown>).ativo;
      delete (d as Record<string, unknown>).empresaId;
    }
    // Quem não vê o dinheiro também não grava (nem apaga) o dinheiro.
    if (!verDinheiro) for (const k of RhService.CAMPOS_DINHEIRO) delete (d as Record<string, unknown>)[k];
    return d;
  }

  async remover(id: number, empresaId: number) {
    await this.obter(id, empresaId);
    // Os comprovantes somem em cascata no banco; os arquivos no bucket, não.
    const anexos = await this.prisma.funcionarioComprovante.findMany({ where: { funcionarioId: id }, select: { arquivo: true } });
    await this.prisma.funcionario.delete({ where: { id } });
    for (const a of anexos) await this.arquivos.remover(a.arquivo);
    return { ok: true };
  }

  // ===== VT e VR por dia trabalhado + dias sem expediente da empresa =====
  /** Afastamentos em que o colaborador NÃO trabalha (abono é dia vendido: ele trabalha). */
  private static readonly AFASTAMENTOS_SEM_TRABALHO = ['ferias', 'licenca', 'atestado'];

  /** "AAAA-MM" pedido, ou o mês corrente no horário de Brasília. */
  private mesOuAtual(mes?: string): { ano: number; mes0: number; chave: string } {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(mes ?? '').trim());
    if (m) return { ano: Number(m[1]), mes0: Number(m[2]) - 1, chave: `${m[1]}-${m[2]}` };
    const agora = new Date(Date.now() - 3 * 3600 * 1000);
    const ano = agora.getUTCFullYear(), mes0 = agora.getUTCMonth();
    return { ano, mes0, chave: `${ano}-${String(mes0 + 1).padStart(2, '0')}` };
  }

  /**
   * VT e VR do mês por colaborador. Quem tem valor POR DIA recebe valor × dias
   * de expediente dele no mês; quem tem VT mensal fixo recebe o fixo. O mês curto
   * (férias coletivas, admissão no meio do mês, férias) sai certo sem conta de cabeça.
   */
  async valesDoMes(empresaId: number, mes?: string) {
    const { ano, mes0, chave } = this.mesOuAtual(mes);
    const ini = new Date(Date.UTC(ano, mes0, 1));
    const fim = new Date(Date.UTC(ano, mes0 + 1, 0));
    const [funcs, recessos, afast] = await Promise.all([
      this.prisma.funcionario.findMany({ where: { empresaId }, orderBy: { nome: 'asc' } }),
      this.prisma.rhRecesso.findMany({ where: { empresaId, inicio: { lte: fim }, fim: { gte: ini } }, orderBy: { inicio: 'asc' } }),
      this.prisma.ferias.findMany({
        where: { funcionario: { empresaId }, tipo: { in: RhService.AFASTAMENTOS_SEM_TRABALHO }, inicio: { lte: fim }, fim: { gte: ini } },
        select: { funcionarioId: true, inicio: true, fim: true },
      }),
    ]);
    const daEmpresa: Periodo[] = recessos.map((r) => ({ inicio: r.inicio, fim: r.fim }));
    const dec = (v: Prisma.Decimal | null) => (v != null ? Number(v) : null);
    const centavos = (v: number) => Math.round(v * 100) / 100;
    const funcionarios = funcs.map((f) => {
      const proprios = afast.filter((a) => a.funcionarioId === f.id).map((a) => ({ inicio: a.inicio, fim: a.fim }));
      const { dias } = diasTrabalhadosNoMes({
        ano, mes0, diasSemana: f.diasSemana, admissao: f.admissao, demissao: f.demissao, parados: [...daEmpresa, ...proprios],
      });
      const vtDia = dec(f.valeTransporteDia), vrDia = dec(f.valeRefeicaoDia);
      const vtFixo = dec(f.valeTransporte), vrFixo = dec(f.valeRefeicao);
      return {
        id: f.id, nome: f.nome, ativo: f.ativo, dias,
        vtDia, vrDia,
        vt: vtDia != null ? centavos(vtDia * dias) : (vtFixo ?? 0),
        vr: vrDia != null ? centavos(vrDia * dias) : (vrFixo ?? 0),
        vtModo: vtDia != null ? 'dia' : vtFixo != null ? 'fixo' : null,
        vrModo: vrDia != null ? 'dia' : vrFixo != null ? 'fixo' : null,
      };
    });
    const feriados = [...feriadosNacionais(ano)]
      .filter(([d]) => d.startsWith(chave))
      .map(([data, nome]) => ({ data, nome }));
    return {
      mes: chave,
      // Seg–sex sem feriado nacional, antes e depois de tirar os dias em que a empresa para.
      diasUteisCalendario: diasTrabalhadosNoMes({ ano, mes0 }).dias,
      diasExpediente: diasTrabalhadosNoMes({ ano, mes0, parados: daEmpresa }).dias,
      feriados,
      recessos: recessos.map((r) => ({ id: r.id, inicio: r.inicio, fim: r.fim, descricao: r.descricao })),
      funcionarios,
    };
  }

  listarRecessos(empresaId: number) {
    return this.prisma.rhRecesso.findMany({ where: { empresaId }, orderBy: { inicio: 'desc' } });
  }

  async criarRecesso(dto: RecessoDto, empresaId: number) {
    const inicio = this.parseData(dto.inicio), fim = this.parseData(dto.fim);
    if (!inicio || !fim || fim < inicio) throw new BadRequestException('Período inválido: o último dia não pode ser antes do primeiro.');
    if (fim.getTime() - inicio.getTime() > 92 * 86400000) throw new BadRequestException('Período longo demais (máximo 3 meses).');
    return this.prisma.rhRecesso.create({ data: { empresaId, inicio, fim, descricao: dto.descricao?.trim() || null } });
  }

  async removerRecesso(id: number, empresaId: number) {
    const r = await this.prisma.rhRecesso.findUnique({ where: { id } });
    if (!r || r.empresaId !== empresaId) throw new NotFoundException('Registro não encontrado.');
    await this.prisma.rhRecesso.delete({ where: { id } });
    return { ok: true };
  }

  // ===== Controle de férias: aquisitivo, limite do concessivo e aviso de vencimento =====
  /** Hoje no horário de Brasília, como dia UTC (é como as datas ficam no banco). */
  private hojeBR(): Date {
    const a = new Date(Date.now() - 3 * 3600 * 1000);
    return new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate()));
  }

  /**
   * Situação das férias de cada colaborador ativo. Vale o que a contabilidade
   * informou (FeriasPeriodo); o que ela não cobre é CALCULADO pela admissão e sai
   * marcado como tal — sem registro de gozo, o período conta como pendente.
   * `alertas` = vencidas ou a vencer em até 2 meses (é o que vai para a Dashboard).
   */
  async feriasControle(empresaId: number, hoje: Date = this.hojeBR()) {
    const [funcs, guardados, agendadas, recessos] = await Promise.all([
      this.prisma.funcionario.findMany({
        where: { empresaId, ativo: true, demissao: null },
        orderBy: { nome: 'asc' },
        select: { id: true, nome: true, cargo: true, admissao: true },
      }),
      this.prisma.feriasPeriodo.findMany({ where: { funcionario: { empresaId } }, orderBy: { aquisitivoInicio: 'asc' } }),
      this.prisma.ferias.findMany({
        where: { funcionario: { empresaId }, tipo: 'ferias', fim: { gte: hoje } },
        orderBy: { inicio: 'asc' },
        select: { id: true, funcionarioId: true, inicio: true, fim: true, dias: true, status: true },
      }),
      this.prisma.rhRecesso.findMany({ where: { empresaId, fim: { gte: hoje } }, orderBy: { inicio: 'asc' }, select: { inicio: true, fim: true, descricao: true } }),
    ]);
    const dia = (x: Date) => x.toISOString().slice(0, 10);
    const semAdmissao: string[] = [];
    const funcionarios = funcs.map((f) => {
      const meus = guardados.filter((g) => g.funcionarioId === f.id);
      // O cálculo só cobre o que a contabilidade ainda não informou.
      const ultimo = meus.length ? meus[meus.length - 1].aquisitivoFim : null;
      const desde = ultimo ? new Date(ultimo.getTime() + 86400000) : f.admissao;
      if (!f.admissao && !meus.length) semAdmissao.push(f.nome);
      const calculados = desde ? periodosCalculados(desde, hoje) : [];
      const periodos = [
        ...meus.map((g) => ({ id: g.id as number | null, base: { aquisitivoInicio: g.aquisitivoInicio, aquisitivoFim: g.aquisitivoFim, limite: g.limite }, diasDireito: g.diasDireito, diasGozados: g.diasGozados, fonte: g.fonte, obs: g.obs })),
        ...calculados.map((c) => ({ id: null as number | null, base: c, diasDireito: 30, diasGozados: 0, fonte: 'calculado', obs: null as string | null })),
      ].map((p) => {
        const s = situacaoDoPeriodo(p.base, p.diasDireito, p.diasGozados, hoje);
        return {
          id: p.id, funcionarioId: f.id, funcionario: f.nome,
          aquisitivoInicio: dia(p.base.aquisitivoInicio), aquisitivoFim: dia(p.base.aquisitivoFim), limite: dia(p.base.limite),
          diasDireito: p.diasDireito, diasGozados: p.diasGozados, saldo: s.saldo,
          situacao: s.situacao, comecarAte: dia(s.comecarAte), diasParaComecar: s.diasParaComecar, diasParaLimite: s.diasParaLimite, naoCabeMais: s.naoCabeMais,
          fonte: p.fonte, obs: p.obs,
        };
      });
      return {
        id: f.id, nome: f.nome, cargo: f.cargo, admissao: f.admissao ? dia(f.admissao) : null,
        agendadas: agendadas.filter((a) => a.funcionarioId === f.id).map((a) => ({ id: a.id, inicio: dia(a.inicio), fim: dia(a.fim), dias: a.dias, status: a.status })),
        periodos,
      };
    });
    const alertas = funcionarios
      .flatMap((f) => f.periodos.filter((p) => p.situacao === 'vencida' || p.situacao === 'a_vencer').map((p) => ({ ...p, agendadas: f.agendadas })))
      .sort((a, b) => a.diasParaComecar - b.diasParaComecar);
    return {
      hoje: dia(hoje), diasAviso: DIAS_AVISO_FERIAS, semAdmissao,
      coletivas: recessos.map((r) => ({ inicio: dia(r.inicio), fim: dia(r.fim), descricao: r.descricao })),
      alertas, funcionarios,
    };
  }

  /** Grava (ou corrige) o período de férias de um colaborador — chave: início do aquisitivo. */
  async salvarFeriasPeriodo(dto: FeriasPeriodoDto, empresaId: number, usuario?: string) {
    await this.obter(dto.funcionarioId, empresaId);
    const ini = this.parseData(dto.aquisitivoInicio);
    if (!ini) throw new BadRequestException('Início do período aquisitivo inválido.');
    const padrao = periodoAPartirDe(ini);
    const fim = this.parseData(dto.aquisitivoFim) ?? padrao.aquisitivoFim;
    const limite = this.parseData(dto.limite) ?? new Date(Date.UTC(fim.getUTCFullYear() + 1, fim.getUTCMonth(), fim.getUTCDate()));
    if (fim <= ini) throw new BadRequestException('O fim do aquisitivo tem de ser depois do início.');
    if (limite <= fim) throw new BadRequestException('A data limite tem de ser depois do fim do aquisitivo.');
    const diasDireito = dto.diasDireito ?? 30;
    const diasGozados = dto.diasGozados ?? 0;
    if (diasGozados > diasDireito) throw new BadRequestException('Dias gozados não pode passar dos dias de direito.');
    const dados = { aquisitivoFim: fim, limite, diasDireito, diasGozados, fonte: dto.fonte || 'manual', obs: dto.obs?.trim() || null, atualizadoPor: usuario || null };
    return this.prisma.feriasPeriodo.upsert({
      where: { funcionarioId_aquisitivoInicio: { funcionarioId: dto.funcionarioId, aquisitivoInicio: ini } },
      create: { funcionarioId: dto.funcionarioId, aquisitivoInicio: ini, ...dados },
      update: dados,
    });
  }

  /** Apaga o registro; o período volta a ser o calculado pela admissão. */
  async removerFeriasPeriodo(id: number, empresaId: number) {
    const p = await this.prisma.feriasPeriodo.findUnique({ where: { id }, include: { funcionario: { select: { empresaId: true } } } });
    if (!p || p.funcionario.empresaId !== empresaId) throw new NotFoundException('Registro não encontrado.');
    await this.prisma.feriasPeriodo.delete({ where: { id } });
    return { ok: true };
  }

  // ===== Comprovantes de pagamento (holerite, vale, VT, VR, 13º, férias) =====
  /** PDF ou foto; 10 MB já é uma foto de celular sem compressão. */
  private static readonly COMPROVANTE_TIPOS_ARQUIVO = ['application/pdf', 'image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
  private static readonly COMPROVANTE_MAX_BYTES = 10 * 1024 * 1024;
  private static readonly COMPROVANTE_CAMPOS = {
    id: true, funcionarioId: true, tipo: true, competencia: true, valor: true, pagoEm: true,
    arquivoNome: true, obs: true, criadoPor: true, criadoEm: true,
  } as const;

  /** Lista sem o conteúdo do arquivo — ele sai pela rota própria, um por vez. */
  async listarComprovantes(funcionarioId: number, empresaId: number) {
    await this.obter(funcionarioId, empresaId);
    return this.prisma.funcionarioComprovante.findMany({
      where: { funcionarioId },
      orderBy: [{ competencia: 'desc' }, { criadoEm: 'desc' }],
      select: RhService.COMPROVANTE_CAMPOS,
    });
  }

  async anexarComprovante(funcionarioId: number, dto: ComprovanteDto, empresaId: number, usuario?: string) {
    await this.obter(funcionarioId, empresaId);
    const partes = ArquivosService.partesDoDataUri(dto.arquivo);
    if (!partes) throw new BadRequestException('Arquivo inválido: envie um PDF ou uma imagem.');
    if (!RhService.COMPROVANTE_TIPOS_ARQUIVO.includes(partes.tipo)) {
      throw new BadRequestException('Formato não aceito: envie PDF, JPG, PNG ou WEBP.');
    }
    if (partes.bytes.length > RhService.COMPROVANTE_MAX_BYTES) {
      throw new BadRequestException('Arquivo muito grande (máximo 10 MB).');
    }
    const pagoEm = dto.pagoEm ? this.parseData(dto.pagoEm) : null;
    if (dto.pagoEm && !pagoEm) throw new BadRequestException('Data de pagamento inválida.');
    // O arquivo sobe antes da linha existir: se a gravação falhar, ele é retirado.
    const arquivo = await this.arquivos.guardar(dto.arquivo, 'rh-comprovantes');
    try {
      return await this.prisma.funcionarioComprovante.create({
        data: {
          funcionarioId,
          tipo: dto.tipo,
          competencia: dto.competencia,
          valor: dto.valor != null ? new Prisma.Decimal(dto.valor) : null,
          pagoEm,
          arquivo,
          arquivoNome: dto.arquivoNome?.trim() || null,
          obs: dto.obs?.trim() || null,
          criadoPor: usuario?.trim() || null,
        },
        select: RhService.COMPROVANTE_CAMPOS,
      });
    } catch (e) {
      await this.arquivos.remover(arquivo);
      throw e;
    }
  }

  private async comprovanteDaEmpresa(id: number, empresaId: number) {
    const c = await this.prisma.funcionarioComprovante.findUnique({
      where: { id },
      include: { funcionario: { select: { empresaId: true, nome: true } } },
    });
    if (!c || c.funcionario.empresaId !== empresaId) throw new NotFoundException('Comprovante não encontrado.');
    return c;
  }

  async arquivoComprovante(id: number, empresaId: number): Promise<{ content: Buffer; contentType: string; filename: string }> {
    const c = await this.comprovanteDaEmpresa(id, empresaId);
    const a = await this.arquivos.bytes(c.arquivo);
    if (!a) throw new NotFoundException('Arquivo do comprovante não encontrado.');
    const nome = (c.arquivoNome || `comprovante-${c.tipo}-${c.competencia}`).replace(/[^\w.\- ]+/g, '_');
    return { content: a.bytes, contentType: a.tipo, filename: nome };
  }

  async removerComprovante(id: number, empresaId: number) {
    const c = await this.comprovanteDaEmpresa(id, empresaId);
    await this.prisma.funcionarioComprovante.delete({ where: { id } });
    await this.arquivos.remover(c.arquivo);
    return { ok: true };
  }

  // ===== Ponto =====
  async pontosDoMes(funcionarioId: number, empresaId: number, mes?: string) {
    await this.obter(funcionarioId, empresaId);
    const where: Prisma.PontoRegistroWhereInput = { funcionarioId };
    const range = this.rangeMes(mes);
    if (range) where.data = { gte: range.ini, lt: range.fim };
    return this.prisma.pontoRegistro.findMany({ where, orderBy: { data: 'asc' } });
  }

  private rangeMes(mes?: string): { ini: Date; fim: Date } | null {
    if (!mes) return null;
    const m = /^(\d{4})-(\d{2})$/.exec(mes.trim());
    if (!m) return null;
    const ano = Number(m[1]), mm = Number(m[2]) - 1;
    return { ini: new Date(Date.UTC(ano, mm, 1)), fim: new Date(Date.UTC(ano, mm + 1, 1)) };
  }

  /** Salva/atualiza um registro de ponto (por funcionário + data). */
  async salvarPonto(item: PontoItemDto, empresaId: number) {
    const func = await this.resolverFuncionario(item, empresaId);
    const data = this.parseData(item.data);
    if (!data) throw new BadRequestException(`Data inválida: ${item.data}`);
    // Sexta tem jornada própria; em feriado e fim de semana tudo o que for trabalhado é extra.
    const jornada = jornadaDoDia(data, func, this.ehFeriado(data));
    const horas = item.falta ? { horasTrabalhadas: 0, horasExtras: 0 } : this.calcularHoras(item, jornada);
    const existente = await this.prisma.pontoRegistro.findFirst({ where: { funcionarioId: func.id, data } });
    const payload = {
      entrada: item.entrada?.trim() || null,
      saidaAlmoco: item.saidaAlmoco?.trim() || null,
      voltaAlmoco: item.voltaAlmoco?.trim() || null,
      saida: item.saida?.trim() || null,
      falta: !!item.falta,
      horasTrabalhadas: horas.horasTrabalhadas != null ? new Prisma.Decimal(horas.horasTrabalhadas) : null,
      horasExtras: horas.horasExtras != null ? new Prisma.Decimal(horas.horasExtras) : null,
      obs: item.obs?.trim() || null,
    };
    if (existente) return this.prisma.pontoRegistro.update({ where: { id: existente.id }, data: payload });
    return this.prisma.pontoRegistro.create({ data: { funcionarioId: func.id, data, ...payload } });
  }

  /** Upload em lote (ex.: CSV do relógio de ponto). Casa por funcionarioId, CPF ou nome. */
  async importarPontos(dto: PontoBatchDto, empresaId: number) {
    const registros = dto.registros || [];
    let ok = 0;
    const erros: string[] = [];
    for (let i = 0; i < registros.length; i++) {
      try {
        await this.salvarPonto(registros[i], empresaId);
        ok++;
      } catch (e) {
        erros.push(`Linha ${i + 1}: ${(e as Error).message}`);
      }
    }
    return { total: registros.length, importados: ok, erros };
  }

  private async resolverFuncionario(item: PontoItemDto, empresaId: number) {
    if (item.funcionarioId) return this.obter(item.funcionarioId, empresaId);
    const cpf = item.cpf?.replace(/\D/g, '');
    if (cpf) {
      const f = await this.prisma.funcionario.findFirst({ where: { empresaId, cpf: { contains: cpf } } });
      if (f) return f;
    }
    if (item.nome) {
      const f = await this.prisma.funcionario.findFirst({ where: { empresaId, nome: { equals: item.nome.trim(), mode: 'insensitive' } } });
      if (f) return f;
    }
    throw new BadRequestException(`Funcionário não encontrado (${item.nome || item.cpf || item.funcionarioId || '?'}).`);
  }

  async removerPonto(id: number, empresaId: number) {
    const p = await this.prisma.pontoRegistro.findUnique({ where: { id }, include: { funcionario: true } });
    if (!p || p.funcionario.empresaId !== empresaId) throw new NotFoundException('Registro não encontrado.');
    await this.prisma.pontoRegistro.delete({ where: { id } });
    return { ok: true };
  }

  // ===== Resumo mensal (folha para a contabilidade) =====
  async resumoMes(empresaId: number, mes: string, verDinheiro = true) {
    const range = this.rangeMes(mes);
    if (!range) throw new BadRequestException('Informe o mês no formato AAAA-MM.');
    const funcs = await this.prisma.funcionario.findMany({ where: { empresaId }, orderBy: { nome: 'asc' } });
    const pontos = await this.prisma.pontoRegistro.findMany({
      where: { funcionarioId: { in: funcs.map((f) => f.id) }, data: { gte: range.ini, lt: range.fim } },
    });
    // Extras separadas pelo adicional: 100 % em domingo e feriado, 60 % nos outros dias.
    type Acum = { horas: number; extras: number; extras100: number; dias: number; faltas: number };
    const zero = (): Acum => ({ horas: 0, extras: 0, extras100: 0, dias: 0, faltas: 0 });
    const porFunc = new Map<number, Acum>();
    for (const p of pontos) {
      const a = porFunc.get(p.funcionarioId) ?? zero();
      a.horas += Number(p.horasTrabalhadas ?? 0);
      const he = Number(p.horasExtras ?? 0);
      if (adicionalDaData(p.data, this.ehFeriado(p.data)) === ADICIONAL_HE_DOMINGO_FERIADO) a.extras100 += he; else a.extras += he;
      if (p.falta) a.faltas += 1; else a.dias += 1;
      porFunc.set(p.funcionarioId, a);
    }
    const linhas = funcs.map((f) => {
      const a = porFunc.get(f.id) ?? zero();
      const cargaMensal = divisorMensal(f); // 44 h semanais → 220, como na folha da contabilidade
      const salario = Number(f.salario ?? 0);
      const valorHora = cargaMensal > 0 ? salario / cargaMensal : 0;
      const valorHoraExtra = valorHora * (1 + ADICIONAL_HE);
      const valorHoraExtra100 = valorHora * (1 + ADICIONAL_HE_DOMINGO_FERIADO);
      const valorExtras = valorHoraExtra * a.extras + valorHoraExtra100 * a.extras100;
      return {
        funcionarioId: f.id,
        nome: f.nome,
        cpf: f.cpf,
        cargo: f.cargo,
        salario: Number(salario.toFixed(2)),
        cargaSemanal: cargaSemanal(f),
        cargaMensal,
        diasTrabalhados: a.dias,
        faltas: a.faltas,
        horasTrabalhadas: Number(a.horas.toFixed(2)),
        horasExtras: Number((a.extras + a.extras100).toFixed(2)),
        horasExtras60: Number(a.extras.toFixed(2)),
        horasExtras100: Number(a.extras100.toFixed(2)),
        valorHora: Number(valorHora.toFixed(2)),
        valorHoraExtra: Number(valorHoraExtra.toFixed(2)),
        valorHoraExtra100: Number(valorHoraExtra100.toFixed(2)),
        valorExtras: Number(valorExtras.toFixed(2)),
        totalComExtras: Number((salario + valorExtras).toFixed(2)),
      };
    });
    const totais = {
      funcionarios: linhas.length,
      horasTrabalhadas: Number(linhas.reduce((s, l) => s + l.horasTrabalhadas, 0).toFixed(2)),
      horasExtras: Number(linhas.reduce((s, l) => s + l.horasExtras, 0).toFixed(2)),
      valorExtras: Number(linhas.reduce((s, l) => s + l.valorExtras, 0).toFixed(2)),
      folha: Number(linhas.reduce((s, l) => s + l.totalComExtras, 0).toFixed(2)),
    };
    if (!verDinheiro) {
      // Horas e faltas ficam; o que deriva do salário sai nulo.
      for (const l of linhas as Record<string, unknown>[]) for (const k of ['salario', 'valorHora', 'valorHoraExtra', 'valorHoraExtra100', 'valorExtras', 'totalComExtras']) l[k] = null;
      return { mes, linhas, totais: { ...totais, valorExtras: null, folha: null }, semValores: true };
    }
    return { mes, linhas, totais, adicionalHE: ADICIONAL_HE * 100, adicionalHE100: ADICIONAL_HE_DOMINGO_FERIADO * 100 };
  }

  // ===== Férias / afastamentos =====
  async listarFerias(empresaId: number, funcionarioId?: number) {
    const where: Prisma.FeriasWhereInput = { funcionario: { empresaId } };
    if (funcionarioId) where.funcionarioId = funcionarioId;
    return this.prisma.ferias.findMany({ where, orderBy: { inicio: 'desc' }, include: { funcionario: { select: { nome: true } } } });
  }

  async criarFerias(dto: FeriasDto, empresaId: number) {
    await this.obter(dto.funcionarioId, empresaId);
    const ini = this.parseData(dto.inicio), fim = this.parseData(dto.fim);
    if (!ini || !fim || fim < ini) throw new BadRequestException('Período de férias inválido.');
    const dias = Math.round((fim.getTime() - ini.getTime()) / 86400000) + 1;
    return this.prisma.ferias.create({
      data: { funcionarioId: dto.funcionarioId, inicio: ini, fim, dias, tipo: dto.tipo || 'ferias', status: dto.status || 'agendada', obs: dto.obs?.trim() || null },
    });
  }

  async removerFerias(id: number, empresaId: number) {
    const fe = await this.prisma.ferias.findUnique({ where: { id }, include: { funcionario: true } });
    if (!fe || fe.funcionario.empresaId !== empresaId) throw new NotFoundException('Registro não encontrado.');
    await this.prisma.ferias.delete({ where: { id } });
    return { ok: true };
  }
}
