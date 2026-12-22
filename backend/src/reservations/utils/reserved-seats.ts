import { Prisma } from '../../generated/prisma/client';
import { ReservationStatus } from '../../generated/prisma/enums';
import { casinoDay, casinoDayStart } from '../casino-day';

// Ajoute à chaque place un booléen `reserved` : vrai si elle a une réservation
// en attente de paiement ou confirmée pour la journée casino en cours.
export async function withReservedSeats<T extends { seats: { id: string }[] }>(
  db: Prisma.TransactionClient,
  tables: T[],
  now = new Date(),
): Promise<(T & { seats: (T['seats'][number] & { reserved: boolean })[] })[]> {
  const allSeatIds = tables.flatMap((table) =>
    table.seats.map((seat) => seat.id),
  );

  if (allSeatIds.length === 0) {
    return tables.map((table) => ({
      ...table,
      seats: table.seats.map((seat) => ({ ...seat, reserved: false })),
    }));
  }

  const day = casinoDay(now);
  const start = casinoDayStart(day);
  const end = casinoDayStart(day, 1);

  const activeReservations = await db.reservation.findMany({
    where: {
      seatId: { in: allSeatIds },
      status: {
        in: [ReservationStatus.PENDING_PAYMENT, ReservationStatus.CONFIRMED],
      },
      arrivalAt: {
        gte: start,
        lt: end,
      },
    },
    select: {
      seatId: true,
    },
  });

  const reservedSeatIds = new Set(activeReservations.map((r) => r.seatId));

  return tables.map((table) => ({
    ...table,
    seats: table.seats.map((seat) => ({
      ...seat,
      reserved: reservedSeatIds.has(seat.id),
    })),
  }));
}
