import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CriarArmarioDto {
  @IsString() @MinLength(1) @MaxLength(60)
  nome!: string;

  @IsOptional() @IsString() @MaxLength(80)
  local?: string;

  /** Quantas gavetas (= relés da placa). */
  @IsInt() @Min(1) @Max(48)
  gavetas!: number;
}

export class AtualizarArmarioDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(60)
  nome?: string;

  @IsOptional() @IsString() @MaxLength(80)
  local?: string;

  @IsOptional() @IsBoolean()
  ativo?: boolean;

  /** Novo total de gavetas. Só aumenta: gaveta com histórico não some. */
  @IsOptional() @IsInt() @Min(1) @Max(48)
  gavetas?: number;
}

export class AtualizarGavetaDto {
  /** Aviamento guardado na gaveta; `null` desvincula. */
  @IsOptional() @IsInt() @IsPositive()
  materialId?: number | null;

  @IsOptional() @IsString() @MaxLength(80)
  descricao?: string | null;

  @IsOptional() @IsBoolean()
  ativo?: boolean;
}

export class CriarRetiradaDto {
  @IsInt() @IsPositive()
  gavetaId!: number;

  @IsNumber({ maxDecimalPlaces: 3 }) @IsPositive()
  quantidade!: number;

  /** OP, pedido ou motivo — sai impresso no romaneio. */
  @IsOptional() @IsString() @MaxLength(120)
  destino?: string;

  /** Dá a saída no estoque quando a gaveta abrir (padrão: sim). */
  @IsOptional() @IsBoolean()
  baixar?: boolean;

  /** Validade do QR, em horas (padrão 8). */
  @IsOptional() @IsInt() @Min(1) @Max(72)
  horas?: number;
}

export class ReimprimirRetiradaDto {
  @IsOptional() @IsInt() @Min(1) @Max(72)
  horas?: number;
}

/** Leitura simulada no próprio ERP (sem o armário físico, ou para teste). */
export class SimularLeituraDto {
  @IsString() @MinLength(4) @MaxLength(80)
  codigo!: string;
}

/** O que a placa do armário envia ao bipar um romaneio. */
export class ValidarDispositivoDto {
  @IsString() @MaxLength(200)
  codigo!: string;
}

/** Aviso da placa: sensor de gaveta (reed switch) ou sinal de vida. */
export class EventoDispositivoDto {
  @IsIn(['ping', 'fechada', 'aberta_demais'])
  tipo!: 'ping' | 'fechada' | 'aberta_demais';

  @IsOptional() @IsInt() @Min(1) @Max(48)
  gaveta?: number;
}
