import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateMaterialDto {
  /** Opcional: se omitido, o sistema gera no padrão MP-CAT-0000 (ou AVI-CAT-0000). */
  @IsOptional()
  @IsString()
  @MaxLength(30)
  codigo?: string;

  /** Prefixo do código gerado: MP (matéria-prima, padrão) ou AVI (aviamento). */
  @IsOptional()
  @IsIn(['MP', 'AVI'], { message: "prefixo deve ser 'MP' ou 'AVI'." })
  prefixo?: 'MP' | 'AVI';

  @IsString()
  @IsNotEmpty({ message: 'Informe a categoria.' })
  @MaxLength(60)
  categoria!: string;

  @IsString()
  @IsNotEmpty({ message: 'Informe a descrição.' })
  @MaxLength(200)
  descricao!: string;
  /** Artigo generico sem cor (MALHA PV, TWO WAY) — agrupa as cores do mesmo material. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  familia?: string;


  @IsOptional()
  @IsString()
  @MaxLength(60)
  cor?: string;

  /** Unidade de medida (un, m, kg, cone...). */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  unidade?: string;

  /** Localização na prateleira/estoque (ex.: "B3") — aparece no romaneio de corte. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  localizacao?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 }, { message: 'saldo deve ter no máximo 3 casas decimais.' })
  @Min(0, { message: 'saldo não pode ser negativo.' })
  saldo?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 3 }, { message: 'minimo deve ter no máximo 3 casas decimais.' })
  @Min(0, { message: 'minimo não pode ser negativo.' })
  minimo?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'custo deve ter no máximo 2 casas decimais.' })
  @Min(0, { message: 'custo não pode ser negativo.' })
  custo?: number;

  // ===== Ficha do tecido/artigo (etiqueta do fabricante) =====
  @IsOptional() @IsInt() @IsPositive() fornecedorId?: number;
  @IsOptional() @IsString() @MaxLength(120) artigo?: string;
  @IsOptional() @IsString() @MaxLength(60) codigoArtigo?: string;
  @IsOptional() @IsString() @MaxLength(200) composicao?: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) largura?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) gramatura?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) gramaturaLinear?: number;
  /** Rendimento da malha comprada por quilo: peças por kg (ex.: 5). `null` limpa. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) pecasPorKg?: number | null;
  /** Símbolos de conservação: 'lavar;alvejar;secar;passar;limpeza' (ver conservacao.ts). */
  @IsOptional() @IsString() @MaxLength(60) conservacao?: string;

  /**
   * `false` tira o material das buscas que OFERECEM material (ficha técnica, nota
   * de entrada, ordem de compra) sem apagar nada. Precisa estar declarado aqui:
   * o ValidationPipe global roda com `forbidNonWhitelisted`, e campo que a tela
   * manda sem o DTO conhecer derruba a requisição inteira.
   */
  @IsOptional() @IsBoolean() ativo?: boolean;
}
