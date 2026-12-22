import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CasinoStatsQueryDto } from './dto/casino-stats-query.dto';
import { buildStats } from './utils/build-stats';
import { statsPeriod } from './utils/stats-period';

@Injectable()
export class StatsService {
  constructor(private readonly prismaService: PrismaService) {}

  // Charge les réservations et paiements de la période (pour une seule table si
  // demandé), puis calcule les statistiques.
  async forCasino(casinoId: string, query: CasinoStatsQueryDto) {
    const { start, end, days } = statsPeriod(query);
    const { tableId } = query;

    if (tableId) {
      const found = await this.prismaService.pokerTable.findFirst({
        where: { id: tableId, casinoId },
        select: { id: true },
      });
      if (!found) throw new NotFoundException('Table not found');
    }

    const seat = { table: { casinoId, id: tableId } };
    const table = { select: { id: true, name: true } };

    const [reservations, payments] = await Promise.all([
      this.prismaService.reservation.findMany({
        where: { seat, arrivalAt: { gte: start, lt: end } },
        select: {
          status: true,
          arrivalAt: true,
          seat: { select: { table } },
        },
      }),

      this.prismaService.payment.findMany({
        where: { reservation: { seat }, createdAt: { gte: start, lt: end } },
        select: {
          amount: true,
          status: true,
          stripeRefundId: true,
          createdAt: true,
          reservation: { select: { seat: { select: { table } } } },
        },
      }),
    ]);

    return buildStats(
      days,
      reservations.map(({ seat, ...r }) => ({
        ...r,
        table: seat.table,
      })),
      payments.map(({ reservation, ...p }) => ({
        ...p,
        table: reservation.seat.table,
      })),
    );
  }
}
