import { Module } from '@nestjs/common';
import { CasinosModule } from '../casinos/casinos.module';
import { StatsController } from './stats.controller';
import { StatsService } from './stats.service';

@Module({
  imports: [CasinosModule],
  controllers: [StatsController],
  providers: [StatsService],
})
export class StatsModule {}
