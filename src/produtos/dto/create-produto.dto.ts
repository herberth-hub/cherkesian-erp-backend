import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * Partes de um conjunto. Lista FECHADA de propósito: em campo livre vira "calça",
 * "Calça" e "CALCA", e o agrupamento por parte deixa de funcionar.
 */
export const PARTES_PECA = ['BLUSA', 'CALÇA', 'BERMUDA', 'JAQUETA', 'COLETE', 'SAIA', 'AVENTAL', 'GORRO'] as const;

/** Uma linha da receita: material (ou família) + consumo, opcionalmente por parte. */
export class ComposicaoItemDto {
  /** Material específico (com cor). Use ISTO ou `familia`, não os dois. */
  @IsOptional() @IsInt() materialId?: number;

  /** Artigo genérico sem cor (ex.: "MALHA PV") — a cor vem do pedido na hora da OP. */
  @IsOptional() @IsString() @MaxLength(80) familia?: string;

  /** Vazio = peça única. Preenchido = parte do conjunto. */
  @IsOptional() @IsIn(PARTES_PECA as unknown as string[]) parte?: string;

  @IsNumber({ maxDecimalPlaces: 4 }) @IsPositive() quantidade!: number;

  @IsOptional() @IsString() @MaxLength(8) unidade?: string;

  /** Consumo por tamanho DESTA linha — a blusa G e a calça G gastam diferente. */
  @IsOptional() @IsObject() porTamanho?: Record<string, number>;
}

/** Campos fiscais reutilizados por create/update de produto (NF-e). */
export class ProdutoFiscalDto {
  @IsOptional() @IsString() @MaxLength(8) ncm?: string;
  @IsOptional() @IsString() @MaxLength(4) cfop?: string;
  @IsOptional() @IsInt() @Min(0) @Max(8) origem?: number;
  @IsOptional() @IsString() @MaxLength(6) unidadeComercial?: string;
  @IsOptional() @IsString() @MaxLength(7) cest?: string;
  @IsOptional() @IsString() @MaxLength(4) icmsCst?: string;
  @IsOptional() @IsString() @MaxLength(2) pisCst?: string;
  @IsOptional() @IsString() @MaxLength(2) cofinsCst?: string;
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'icmsAliquota deve ter no máximo 2 casas.' })
  @Min(0)
  @Max(100)
  icmsAliquota?: number;
}

/**
 * Tecido ADICIONAL do produto (secundário, terceiro, quarto…): forro, gola em
 * outra malha, recorte de outra cor. Vira uma linha a mais da receita, com o
 * próprio consumo por tamanho. O tecido principal continua nos campos `tecido*`.
 */
export class TecidoAdicionalDto {
  /** id da linha da receita quando o tecido já estava gravado (edição). */
  @IsOptional() @IsInt() @IsPositive() id?: number;
  @IsInt() @IsPositive() materialId!: number;
  /** Consumo padrão por peça; pode faltar se vier o consumo por tamanho. */
  @IsOptional() @IsNumber() @Min(0) quantidade?: number;
  @IsOptional() @IsString() @MaxLength(8) unidade?: string;
  @IsOptional() @IsObject() porTamanho?: Record<string, number>;
}

/** Uma linha da tabela de medidas (grade) da ficha técnica. */
export class FichaMedidaDto {
  @IsString()
  @IsNotEmpty({ message: 'Informe a descrição da medida.' })
  @MaxLength(80)
  descricao!: string;

  @IsOptional() @IsString() @MaxLength(20) tolerancia?: string;

  /** Valores por tamanho: { "PP": "43", "P": "47", ... } (strings livres). */
  @IsOptional() @IsObject() valores?: Record<string, string>;

  @IsOptional() @IsInt() @Min(0) ordem?: number;
}

/** Campos descritivos da ficha técnica (herda os fiscais). */
export class ProdutoFichaDto extends ProdutoFiscalDto {
  @IsOptional() @IsString() @MaxLength(60) referencia?: string;
  @IsOptional() @IsInt() @IsPositive() fornecedorId?: number;
  /** Código/artigo deste produto NO FORNECEDOR (revenda) — puxado na OC. */
  @IsOptional() @IsString() @MaxLength(60) codigoFornecedor?: string;
  /** Nome do produto NO FORNECEDOR (como ele chama o artigo) — puxado na OC. */
  @IsOptional() @IsString() @MaxLength(200) descricaoFornecedor?: string;
  @IsOptional() @IsString() @MaxLength(80) marca?: string;
  @IsOptional() @IsString() @MaxLength(60) linha?: string;
  @IsOptional() @IsString() @MaxLength(60) grupo?: string;
  @IsOptional() @IsString() @MaxLength(300, { message: 'Modelagem: no máximo 300 caracteres.' }) modelagem?: string;
  @IsOptional() @IsString() @MaxLength(200, { message: 'Tecido: no máximo 200 caracteres.' }) tecido?: string;
  @IsOptional() @IsString() @MaxLength(300, { message: 'Composição: no máximo 300 caracteres.' }) composicao?: string;
  /** Tecido homologado do estoque vinculado (cria/atualiza a receita BOM). */
  @IsOptional() @IsInt() tecidoMaterialId?: number;
  @IsOptional() @IsNumber() tecidoConsumo?: number;
  @IsOptional() @IsString() @MaxLength(8) tecidoUnidade?: string;
  /** Consumo por tamanho { "PP":1.70, "M":1.80, ... } — precisão por tamanho na OP. */
  @IsOptional() @IsObject() tecidoConsumoPorTamanho?: Record<string, number>;
  /**
   * RECEITA COMPLETA (substitui o tecido único quando enviada). Uma linha por
   * material: no conjunto, um tecido para a blusa e outro para a calça, cada um com
   * o seu consumo e a sua grade. `familia` deixa a cor para o pedido resolver.
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ComposicaoItemDto)
  composicaoMateriais?: ComposicaoItemDto[];
  /**
   * Tecidos ADICIONAIS mostrados na ficha (secundário, terceiro…). Só cria ou
   * altera as linhas enviadas — lista vazia não apaga nada.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => TecidoAdicionalDto)
  tecidosAdicionais?: TecidoAdicionalDto[];
  /** Linhas da receita que o usuário tirou da ficha (ids). Única forma de remover. */
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsInt({ each: true }) tecidosRemovidos?: number[];
  /** Peso e embalagem (p/ peso líquido/bruto e volumes no pedido/NF). */
  @IsOptional() @IsNumber() pesoUnitario?: number;
  @IsOptional() @IsObject() pesoPorTamanho?: Record<string, number>;
  /** Código do cliente por tamanho { "36":"MC0400054", ... } — 1 produto com vários códigos por tamanho. */
  @IsOptional() @IsObject() codigosPorTamanho?: Record<string, string>;
  @IsOptional() @IsInt() caixaId?: number;
  @IsOptional() @IsInt() pecasPorCaixa?: number;
  @IsOptional() @IsInt() fardoId?: number;
  @IsOptional() @IsInt() pecasPorFardo?: number;
  /** Produto "principal" equivalente (para a expedição reconhecer etiquetas de códigos diferentes como a mesma peça). null = limpar. */
  @IsOptional() @IsInt() equivalenteId?: number | null;
  @IsOptional() @IsString() @MaxLength(6000) especificacoes?: string;
  @IsOptional() @IsString() @MaxLength(4000) observacoes?: string;
  // Fotos em data URI base64 (comprimidas no cliente). Limite alto p/ imagens.
  @IsOptional() @IsString() @MaxLength(4_000_000) fotoModelo?: string;
  @IsOptional() @IsString() @MaxLength(4_000_000) fotoModelagem?: string;
  // Arquivo da modelagem Audaces (.adsx/.zip) em data URI base64.
  @IsOptional() @IsString() @MaxLength(12_000_000) arquivoModelagem?: string;
  @IsOptional() @IsString() @MaxLength(200) arquivoModelagemNome?: string;
  /**
   * Logos vetorizados do cliente (.ai/.eps/.svg/.cdr/.pdf) — base do bordado/estampa.
   * Uma peça costuma ter vários (peito, costas, manga, patrocinador), então é lista.
   * O serviço valida a quantidade e o tamanho: ver LOGOS_MAX / LOGO_MAX_BYTES.
   */
  @IsOptional() @IsArray() logosVetor?: Array<{ nome?: string; data?: string }>;
  /** Legado: primeiro logo. Mantido em sincronia com logosVetor[0]. */
  @IsOptional() @IsString() @MaxLength(12_000_000) logoVetor?: string;
  @IsOptional() @IsString() @MaxLength(200) logoVetorNome?: string;
  /** Ficha técnica original enviada pelo cliente (PDF/imagem). */
  @IsOptional() @IsString() @MaxLength(12_000_000) fichaCliente?: string;
  @IsOptional() @IsString() @MaxLength(200) fichaClienteNome?: string;
  /** Mapa de aplicacao DTF/bordado — imagem entra como pagina da ficha tecnica. */
  @IsOptional() @IsString() @MaxLength(12_000_000) mapaDtf?: string;
  @IsOptional() @IsString() @MaxLength(200) mapaDtfNome?: string;
  /** Ficha técnica: projeto, revisão e detalhes de construção (linha "Rótulo: valor"). */
  @IsOptional() @IsString() @MaxLength(200) projeto?: string;
  @IsOptional() @IsString() @MaxLength(20) revisao?: string;
  @IsOptional() @IsString() @MaxLength(4000) detalhes?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FichaMedidaDto)
  medidas?: FichaMedidaDto[];

  /** Aplicações da receita (bordado/DTF/silk) com o tamanho. Sai na ficha técnica. */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AplicacaoDto)
  aplicacoes?: AplicacaoDto[];

  /** Sugestão de encaixe do CAD/Audaces (tecido, largura, tamanhos, aproveitamento). Sai na OP e no plano de corte. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => EncaixeDto)
  encaixes?: EncaixeDto[];
}

/** Uma sugestão de encaixe: tecido ramado/tubular, largura (m), tamanhos no mesmo risco e % de aproveitamento. */
export class EncaixeDto {
  @IsIn(['ramado', 'tubular'], { message: 'Tecido do encaixe: ramado ou tubular.' }) tecido!: 'ramado' | 'tubular';
  @IsNumber({ maxDecimalPlaces: 3 }) @IsPositive({ message: 'Informe a largura do tecido (m).' }) largura!: number;
  @IsString() @IsNotEmpty({ message: 'Informe os tamanhos do encaixe (ex.: P + GG).' }) @MaxLength(80) tamanhos!: string;
  @IsNumber({ maxDecimalPlaces: 1 }) @IsPositive({ message: 'Informe o % de aproveitamento.' }) @Max(100, { message: 'Aproveitamento vai até 100%.' }) aproveitamento!: number;
  @IsOptional() @IsString() @MaxLength(80) obs?: string;
}

/** Uma aplicação da receita técnica: tipo (Bordado/DTF/Silk) + tamanho (livre) + local opcional. */
export class AplicacaoDto {
  @IsString() @IsNotEmpty({ message: 'Informe o tipo da aplicação.' }) @MaxLength(40) tipo!: string;
  @IsOptional() @IsString() @MaxLength(60) tamanho?: string;
  @IsOptional() @IsString() @MaxLength(80) local?: string;
  /**
   * Quanto a aplicação custa POR PEÇA, em reais.
   *
   * Bordado e silk são comprados de terceiro e cobrados por peça, não por metro
   * de tecido. Sem este campo o custo do produto só contava o pano: uma camiseta
   * com dois silks parecia custar o mesmo que a lisa, e a margem saía dessa
   * diferença sem ninguém ver.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'custo da aplicação deve ter no máximo 2 casas decimais.' })
  @Min(0, { message: 'custo da aplicação não pode ser negativo.' })
  custo?: number;
}

export class CreateProdutoDto extends ProdutoFichaDto {
  /** Opcional: se omitido, o sistema gera no padrão PRD-CAT-0000. */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  codigo?: string;

  @IsString()
  @IsNotEmpty({ message: 'Informe a categoria.' })
  @MaxLength(60)
  categoria!: string;

  @IsString()
  @IsNotEmpty({ message: 'Informe a descrição.' })
  @MaxLength(200)
  descricao!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  cor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  grade?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'precoBase deve ter no máximo 2 casas decimais.' })
  @IsPositive({ message: 'precoBase deve ser positivo.' })
  precoBase?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'custo deve ter no máximo 2 casas decimais.' })
  @Min(0)
  custo?: number;

  /**
   * O que a facção cobra para costurar UMA peça deste produto.
   *
   * Lançado peça a peça, e não rateado junto com a folha e o aluguel, porque a
   * costura varia demais entre produtos — ratear igual encareceria a peça
   * simples e barataria a complexa.
   */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'custo de facção deve ter no máximo 2 casas decimais.' })
  @Min(0, { message: 'custo de facção não pode ser negativo.' })
  custoFaccao?: number;

  /** produção (industrializado, gera OP) | revenda (comprado p/ revender). */
  @IsOptional() @IsIn(['producao', 'revenda']) tipo?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'precoEspecial deve ter no máximo 2 casas.' })
  @Min(0)
  precoEspecial?: number;

  /** Tamanhos da tabela especial, ex.: "G1,G2,G3,G4,G5". */
  @IsOptional() @IsString() @MaxLength(120) tamsEspeciais?: string;

  /** Grupo de cliente dono do produto (ex.: SANTA CASA DE SBC). */
  @IsOptional() @IsString() @MaxLength(120) clienteGrupo?: string;

  @IsOptional() @IsInt() @IsPositive() clienteId?: number;

  /** Setor de uso (ex.: HIGIENE/LIMPEZA). */
  @IsOptional() @IsString() @MaxLength(80) setor?: string;

  /**
   * Composição do conjunto: [{ produtoId, quantidade }].
   * Quando presente, ao gerar OP o conjunto explode nas OPs dos componentes.
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ComponenteDto)
  componentes?: ComponenteDto[];
}

/** Um componente do conjunto (produto filho + quantidade por conjunto). */
export class ComponenteDto {
  @IsInt() @IsPositive() produtoId!: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @IsPositive() quantidade?: number;
}
