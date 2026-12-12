import { Prisma } from '../../generated/prisma/client';
import { ReservationStatus } from '@transcendence/shared';

export interface CancelledUserReservations {
  // CONFIRMED (passées ou à venir) -> CANCELLED : à rembourser (refundIfOrphan)
  cancelledIds: string[];
  // PENDING_PAYMENT -> EXPIRED : intents Stripe à annuler (cancelIntents)
  expiredIds: string[];
}

// Suppression de compte (RGPD) : annule toutes les réservations CONFIRMED de
// l'utilisateur, y compris celles dont l'heure d'arrivée est passée sans check-in,
// et expire celles en attente de paiement. Les SEATED sont refusées avant (409
// dans deleteAccount). Fonction simple (pas un service) :
// elle n'utilise que le client de transaction reçu, donc UsersModule n'a pas à
// importer ReservationsModule (sinon boucle Users -> Reservations -> Casinos
// -> Auth -> Users). Stripe n'est PAS appelé ici : il passe après le commit.
export async function cancelUserReservations(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<CancelledUserReservations> {
  const now = new Date();
  const expired = await tx.reservation.updateManyAndReturn({
    where: { userId, status: ReservationStatus.PENDING_PAYMENT },
    data: { status: ReservationStatus.EXPIRED },
    select: { id: true },
  });
  const cancelled = await tx.reservation.updateManyAndReturn({
    where: {
      userId,
      status: ReservationStatus.CONFIRMED,
    },
    data: { status: ReservationStatus.CANCELLED, cancelledAt: now },
    select: { id: true },
  });
  return {
    cancelledIds: cancelled.map((r) => r.id),
    expiredIds: expired.map((r) => r.id),
  };
}
