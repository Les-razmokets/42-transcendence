import { IsISO8601, IsOptional, IsUUID, Matches } from 'class-validator';
import { DAY } from '../../payments/dto/casino-payments-query.dto';

export class CasinoStatsQueryDto {
  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  from?: string;

  @IsOptional()
  @Matches(DAY)
  @IsISO8601({ strict: true })
  to?: string;

  @IsOptional()
  @IsUUID()
  tableId?: string;
}
