import { IsEnum, IsInt, IsNotEmpty, IsString, Max, MaxLength, Min } from 'class-validator';
import { PokerVariant } from '../../generated/prisma/enums';

export class CreateTableDto {
  @MaxLength(50)
  @IsNotEmpty()
  @IsString()
  name: string;

  @IsEnum(PokerVariant)
  variant: PokerVariant;

  @IsInt()
  @Min(1)
  smallBlind: number;

  @IsInt()
  @Min(1)
  bigBlind: number;

  @IsInt()
  @Min(2)
  @Max(10)
  maxSeats: number;
}
