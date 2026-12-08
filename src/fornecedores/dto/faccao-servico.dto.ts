import { IsInt, IsNumber, IsOptional, IsPositive, IsString, MaxLength } from 'class-validator';

/** Um serviço que a facção presta para UM produto, com o preço por peça. */
export class SalvarFaccaoServicoDto {
  @IsInt()
  @IsPositive()
  produtoId!: number;

  /** costura | corte | acabamento | bordado | silk (validado na regra). */
  @IsString()
  @MaxLength(40)
  servico!: string;

  @IsNumber({ maxDecimalPlaces: 4 }, { message: 'Informe o preço por peça.' })
  preco!: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  obs?: string;
}
