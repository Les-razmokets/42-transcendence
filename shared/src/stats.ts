import { z } from 'zod';
import { ReservationStatus } from './enums.js';

export const casinoStatsSchema = z.object({
  totals: z.object({
    reservations: z.int(),
    collected: z.int(),
    refunded: z.int(),
    net: z.int(),
    noShowRate: z.number().min(0).max(1),
  }),
  byDay: z.array(
    z.object({
      day: z.iso.date(),
      reservations: z.int(),
      collected: z.int(),
      refunded: z.int(),
    }),
  ),
  byTable: z.array(
    z.object({
      tableId: z.string(),
      name: z.string(),
      reservations: z.int(),
      net: z.int(),
    }),
  ),
  byStatus: z.array(
    z.object({
      status: z.enum(ReservationStatus),
      count: z.int(),
    }),
  ),
});
export type CasinoStats = z.infer<typeof casinoStatsSchema>;
export type CasinoStatsInput = z.input<typeof casinoStatsSchema>;
