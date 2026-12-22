import { describe, expect, it } from '@jest/globals';
import {
  casinoStatsSchema,
  PaymentStatus,
  ReservationStatus,
} from '@transcendence/shared';
import {
  buildStats,
  type StatsPayment,
  type StatsReservation,
} from '../utils/build-stats';

const DAYS = ['2026-11-02', '2026-11-03', '2026-11-04'];
const A = { id: 'table-a', name: 'A' };
const B = { id: 'table-b', name: 'B' };
const NOON = '2026-11-02T11:00:00Z';

// Fabrique une réservation de test, par défaut à midi sur la table A.
const reservation = (
  status: ReservationStatus,
  arrivalAt = NOON,
  table = A,
): StatsReservation => ({ status, arrivalAt: new Date(arrivalAt), table });

// Fabrique un paiement de test, par défaut à midi sur la table A.
const payment = (
  status: PaymentStatus,
  amount: number,
  { createdAt = NOON, table = A, stripeRefundId = null as string | null } = {},
): StatsPayment => ({
  status,
  amount,
  stripeRefundId,
  createdAt: new Date(createdAt),
  table,
});

describe('buildStats', () => {
  it('no data -> zeros, one entry per day, empty byTable and byStatus', () => {
    expect(buildStats(DAYS, [], [])).toEqual({
      totals: {
        reservations: 0,
        collected: 0,
        refunded: 0,
        net: 0,
        noShowRate: 0,
      },
      byDay: DAYS.map((day) => ({
        day,
        reservations: 0,
        collected: 0,
        refunded: 0,
      })),
      byTable: [],
      byStatus: [],
    });
  });

  it('PENDING_PAYMENT and EXPIRED only count in byStatus', () => {
    const stats = buildStats(
      DAYS,
      [
        reservation(ReservationStatus.PENDING_PAYMENT),
        reservation(ReservationStatus.EXPIRED),
        reservation(ReservationStatus.CONFIRMED),
      ],
      [],
    );

    expect(stats.totals.reservations).toBe(1);
    expect(stats.byDay[0].reservations).toBe(1);
    expect(stats.byTable[0].reservations).toBe(1);
    expect(stats.byStatus).toHaveLength(3);
    for (const { count } of stats.byStatus) expect(count).toBe(1);
  });

  it('noShowRate = NO_SHOW / (SEATED + COMPLETED + NO_SHOW)', () => {
    const { totals } = buildStats(
      DAYS,
      [
        reservation(ReservationStatus.NO_SHOW),
        reservation(ReservationStatus.SEATED),
        reservation(ReservationStatus.COMPLETED),
        reservation(ReservationStatus.COMPLETED),
        // not resolved: ignored by the rate
        reservation(ReservationStatus.CONFIRMED),
        reservation(ReservationStatus.CANCELLED),
      ],
      [],
    );

    expect(totals.noShowRate).toBe(0.25);
  });

  it('02:00 in Paris belongs to the previous casino day', () => {
    const night = '2026-11-04T01:00:00Z';

    const { byDay } = buildStats(
      DAYS,
      [reservation(ReservationStatus.COMPLETED, night)],
      [payment(PaymentStatus.SUCCEEDED, 10000, { createdAt: night })],
    );

    expect(byDay[1]).toEqual({
      day: '2026-11-03',
      reservations: 1,
      collected: 10000,
      refunded: 0,
    });
    expect(byDay[2].reservations).toBe(0);
  });

  // Its reservation arrives outside the period: only the payment is listed.
  it('a table with a payment but no reservation is in byTable', () => {
    const { byTable } = buildStats(
      DAYS,
      [reservation(ReservationStatus.COMPLETED)],
      [payment(PaymentStatus.SUCCEEDED, 10000, { table: B })],
    );

    expect(byTable).toEqual([
      { tableId: A.id, name: A.name, reservations: 1, net: 0 },
      { tableId: B.id, name: B.name, reservations: 0, net: 10000 },
    ]);
  });

  it('byDay and byTable add up to totals, and the result fits the contract', () => {
    const stats = buildStats(
      DAYS,
      [
        reservation(ReservationStatus.COMPLETED),
        reservation(ReservationStatus.NO_SHOW, '2026-11-03T19:00:00Z', B),
      ],
      [
        payment(PaymentStatus.SUCCEEDED, 30000),
        payment(PaymentStatus.SUCCEEDED, 10000, { stripeRefundId: 're_1' }),
        payment(PaymentStatus.REFUNDED, 20000, {
          createdAt: '2026-11-04T19:00:00Z',
          table: B,
          stripeRefundId: 're_2',
        }),
        payment(PaymentStatus.PENDING, 50000),
      ],
    );
    // Additionne une liste de nombres.
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

    expect(stats.totals).toMatchObject({
      reservations: 2,
      collected: 60000,
      refunded: 30000,
      net: 30000,
    });
    expect(sum(stats.byDay.map((d) => d.reservations))).toBe(2);
    expect(sum(stats.byDay.map((d) => d.collected))).toBe(60000);
    expect(sum(stats.byDay.map((d) => d.refunded))).toBe(30000);
    expect(sum(stats.byTable.map((t) => t.net))).toBe(30000);
    expect(casinoStatsSchema.parse(stats)).toEqual(stats);
  });
});
