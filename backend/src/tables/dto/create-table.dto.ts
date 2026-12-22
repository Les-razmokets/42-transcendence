import { IsEnum, IsInt, IsNotEmpty, IsString, Max, MaxLength, Min } from 'class-validator';
import { PokerVariant } from '../../generated/prisma/enums';
import { Transform } from 'class-transformer';
import { trim } from '../../users/dto/users.dto';
import { MAX_BLIND } from '@transcendence/shared';

export class CreateTableDto {
  @Transform(trim)
  @MaxLength(50)
  @IsNotEmpty()
  @IsString()
  name: string;

  @IsEnum(PokerVariant)
  variant: PokerVariant;

  @IsInt()
  @Min(1)
  @Max(MAX_BLIND)
  smallBlind: number;

  @IsInt()
  @Min(1)
  @Max(MAX_BLIND)
  bigBlind: number;

  @IsInt()
  @Min(2)
  @Max(10)
  maxSeats: number;
}
