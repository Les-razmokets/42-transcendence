import { ReservationStatus, type CasinoStats } from '@transcendence/shared';
import type { Payment, Reservation } from '../../generated/prisma/client';
import { paymentTotals } from '../../payments/utils/payment-totals';
import { casinoDay } from '../../reservations/casino-day';

type Table = { id: string; name: string };

export type StatsReservation = Pick<Reservation, 'status' | 'arrivalAt'> & {
  table: Table;
};
export type StatsPayment = Pick<
  Payment,
  'amount' | 'status' | 'stripeRefundId' | 'createdAt'
> & { table: Table };

// Never became a real booking: only counted in byStatus.
const IGNORED: ReservationStatus[] = [
  ReservationStatus.PENDING_PAYMENT,
  ReservationStatus.EXPIRED,
];

// Calcule les totaux et les répartitions par jour, par table et par statut. Les
// réservations jamais payées n'apparaissent que dans la répartition par statut.
export function buildStats(
  days: string[],
  reservations: StatsReservation[],
  payments: StatsPayment[],
): CasinoStats {
  const counted = reservations.filter((r) => !IGNORED.includes(r.status));
  // Compte les réservations qui ont ce statut.
  const countOf = (status: ReservationStatus) =>
    reservations.filter((r) => r.status === status).length;

  // 1. totals
  const { collected, refunded } = paymentTotals(payments);
  const net = collected - refunded;

  const noShows = countOf(ReservationStatus.NO_SHOW);
  const resolved =
    countOf(ReservationStatus.SEATED) +
    countOf(ReservationStatus.COMPLETED) +
    noShows;
  const noShowRate = resolved === 0 ? 0 : noShows / resolved;

  const totals = {
    reservations: counted.length,
    collected,
    refunded,
    net,
    noShowRate,
  };

  // 2. byDay (casinoDay is slow: call it once per row, not once per day)
  const reservationDays = counted.map((r) => casinoDay(r.arrivalAt));
  const datedPayments = payments.map((p) => ({
    ...p,
    day: casinoDay(p.createdAt),
  }));

  const byDay = days.map((day) => ({
    day,
    reservations: reservationDays.filter((d) => d === day).length,
    ...paymentTotals(datedPayments.filter((p) => p.day === day)),
  }));

  // 3. byTable
  const tables = new Map(
    [...counted, ...payments].map(({ table }) => [table.id, table.name]),
  );

  const byTable = Array.from(tables, ([tableId, name]) => {
    const tableReservations = counted.filter((r) => r.table.id === tableId);
    const tablePayments = payments.filter((p) => p.table.id === tableId);
    const tableTotals = paymentTotals(tablePayments);

    return {
      tableId,
      name,
      reservations: tableReservations.length,
      net: tableTotals.collected - tableTotals.refunded,
    };
  });

  // 4. byStatus
  const byStatus = Object.values(ReservationStatus)
    .map((status) => ({
      status,
      count: countOf(status),
    }))
    .filter((entry) => entry.count > 0);

  return { totals, byDay, byTable, byStatus };
}
