import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  SerializeOptions,
} from '@nestjs/common';
import { casinoStatsSchema } from '@transcendence/shared';
import { RequireCasinoRole } from '../casinos/utils/casinos-role.decorator';
import { CasinoStatsQueryDto } from './dto/casino-stats-query.dto';
import { StatsService } from './stats.service';

@Controller('casinos/:casinoId/stats')
export class StatsController {
  constructor(private readonly statsService: StatsService) {}

  @RequireCasinoRole('FLOOR')
  @Get()
  @SerializeOptions({ schema: casinoStatsSchema })
  forCasino(
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Query() query: CasinoStatsQueryDto,
  ) {
    return this.statsService.forCasino(casinoId, query);
  }
}
