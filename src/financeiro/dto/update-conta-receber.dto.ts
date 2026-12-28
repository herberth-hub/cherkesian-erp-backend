import { IsDateString, IsNumber, IsOptional, IsPositive, IsString, MaxLength, ValidateIf, Min } from 'class-validator';

/** Edição de título a receber — vencimento e/ou valor. */
export class UpdateContaReceberDto {
  @IsOptional()
  @IsDateString()
  vencimento?: string;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'valor deve ter no máximo 2 casas decimais.' })
  @IsPositive()
  valor?: number;

  /** Observação interna (não vai para o cliente). '' apaga. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  obs?: string;

  /**
   * DUPLICATA DESCONTADA: data da antecipação (ISO). null desfaz. Marcado, o
   * título sai das projeções de a receber (ver antecipacao.util.ts).
   */
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsDateString()
  antecipadoEm?: string | null;

  /** Instituição + nº do borderô (ex.: "Socred · borderô 252278"). */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  antecipacao?: string;

  /** Juros do desconto deste título. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  antecipacaoJuros?: number;
}
