import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  SerializeOptions,
  StreamableFile,
} from '@nestjs/common';
import { casinoStatsSchema } from '@transcendence/shared';
import { RequireCasinoRole } from '../casinos/utils/casinos-role.decorator';
import { CasinoStatsQueryDto } from './dto/casino-stats-query.dto';
import { StatsService } from './stats.service';
import { statsCsv } from './utils/stats-csv';

@Controller('casinos/:casinoId/stats')
export class StatsController {
  constructor(private readonly statsService: StatsService) {}

  // Renvoie les statistiques d'un casino sur une période, pour le staff (FLOOR
  // minimum).
  @RequireCasinoRole('FLOOR')
  @Get()
  @SerializeOptions({ schema: casinoStatsSchema })
  forCasino(
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Query() query: CasinoStatsQueryDto,
  ) {
    return this.statsService.forCasino(casinoId, query);
  }

  // Télécharge les statistiques par jour en CSV, avec la période dans le nom du
  // fichier.
  @RequireCasinoRole('FLOOR')
  @Get('export')
  async exportCsv(
    @Param('casinoId', new ParseUUIDPipe()) casinoId: string,
    @Query() query: CasinoStatsQueryDto,
  ) {
    const { byDay } = await this.statsService.forCasino(casinoId, query);
    const filename = `stats_${byDay[0].day}_${byDay[byDay.length - 1].day}.csv`;
    return new StreamableFile(Buffer.from(statsCsv(byDay)), {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="${filename}"`,
    });
  }
}
