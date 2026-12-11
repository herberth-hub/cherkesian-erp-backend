import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsInt, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export class CreateFuncionarioDto {
  @IsString() @IsNotEmpty({ message: 'Informe o nome do funcionário.' }) @MaxLength(160) nome!: string;
  @IsOptional() @IsString() @MaxLength(20) cpf?: string;
  @IsOptional() @IsString() @MaxLength(80) cargo?: string;
  @IsOptional() @IsString() @MaxLength(80) setor?: string;
  @IsOptional() @IsString() @MaxLength(30) admissao?: string;
  @IsOptional() @IsString() @MaxLength(30) demissao?: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) salario?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) jornadaDiaria?: number;
  /** Horas na sexta-feira quando diferem de segunda a quinta; null limpa (volta a ser igual). */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) jornadaSexta?: number | null;
  @IsOptional() @IsInt() @Min(1) diasSemana?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) valeTransporte?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) valeRefeicao?: number;
  /** VT e VR por dia trabalhado (o mês sai de valor × dias de expediente). */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) valeTransporteDia?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) valeRefeicaoDia?: number;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) adiantamento?: number;
  @IsOptional() @IsString() @MaxLength(120) banco?: string;
  @IsOptional() @IsString() @MaxLength(140) pixChave?: string;
  @IsOptional() @IsBoolean() ativo?: boolean;
  @IsOptional() @IsString() @MaxLength(2000) obs?: string;
}

export class UpdateFuncionarioDto extends CreateFuncionarioDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(160) nome!: string;
}

export class PontoItemDto {
  @IsOptional() @IsInt() funcionarioId?: number;
  /** Identificação alternativa quando vem de upload (CSV): casa por CPF ou nome. */
  @IsOptional() @IsString() @MaxLength(20) cpf?: string;
  @IsOptional() @IsString() @MaxLength(160) nome?: string;
  @IsString() @IsNotEmpty({ message: 'Informe a data (AAAA-MM-DD).' }) @MaxLength(30) data!: string;
  @IsOptional() @IsString() @MaxLength(5) entrada?: string;
  @IsOptional() @IsString() @MaxLength(5) saidaAlmoco?: string;
  @IsOptional() @IsString() @MaxLength(5) voltaAlmoco?: string;
  @IsOptional() @IsString() @MaxLength(5) saida?: string;
  @IsOptional() @IsBoolean() falta?: boolean;
  @IsOptional() @IsString() @MaxLength(200) obs?: string;
}

export class PontoBatchDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PontoItemDto)
  registros!: PontoItemDto[];
}

export class FeriasDto {
  @IsInt() funcionarioId!: number;
  @IsString() @IsNotEmpty({ message: 'Informe o início.' }) @MaxLength(30) inicio!: string;
  @IsString() @IsNotEmpty({ message: 'Informe o fim.' }) @MaxLength(30) fim!: string;
  @IsOptional() @IsIn(['ferias', 'abono', 'licenca', 'atestado']) tipo?: string;
  @IsOptional() @IsIn(['agendada', 'gozada']) status?: string;
  @IsOptional() @IsString() @MaxLength(400) obs?: string;
}

/** Tipos de comprovante de pagamento ao colaborador. */
export const TIPOS_COMPROVANTE = ['holerite', 'vale', 'vt', 'vr', 'decimo_1', 'decimo_2', 'ferias'] as const;

export class ComprovanteDto {
  @IsIn(TIPOS_COMPROVANTE as unknown as string[], { message: 'Tipo de comprovante inválido.' }) tipo!: string;
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Informe a competência (mês/ano).' }) competencia!: string;
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) valor?: number;
  @IsOptional() @IsString() @MaxLength(30) pagoEm?: string;
  /** Arquivo (PDF ou imagem) em data URI base64. */
  @IsString() @IsNotEmpty({ message: 'Anexe o arquivo do comprovante.' }) arquivo!: string;
  @IsOptional() @IsString() @MaxLength(160) arquivoNome?: string;
  @IsOptional() @IsString() @MaxLength(300) obs?: string;
}

/** Dias sem expediente da empresa (férias coletivas, recesso, ponte, feriado local). */
export class RecessoDto {
  @IsString() @IsNotEmpty({ message: 'Informe o primeiro dia parado.' }) @MaxLength(30) inicio!: string;
  @IsString() @IsNotEmpty({ message: 'Informe o último dia parado.' }) @MaxLength(30) fim!: string;
  @IsOptional() @IsString() @MaxLength(120) descricao?: string;
}

/** Período de férias informado pela contabilidade (ou acertado à mão). */
export class FeriasPeriodoDto {
  @IsInt() @Min(1) funcionarioId!: number;
  @IsString() @IsNotEmpty({ message: 'Informe o início do período aquisitivo.' }) @MaxLength(30) aquisitivoInicio!: string;
  /** Em branco = 12 meses a partir do início. */
  @IsOptional() @IsString() @MaxLength(30) aquisitivoFim?: string;
  /** Data limite (fim do concessivo). Em branco = 12 meses depois do aquisitivo. */
  @IsOptional() @IsString() @MaxLength(30) limite?: string;
  @IsOptional() @IsInt() @Min(0) @Max(30) diasDireito?: number;
  @IsOptional() @IsInt() @Min(0) @Max(30) diasGozados?: number;
  @IsOptional() @IsIn(['contabilidade', 'manual']) fonte?: string;
  @IsOptional() @IsString() @MaxLength(300) obs?: string;
}
