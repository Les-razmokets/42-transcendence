import { Prisma } from '../../generated/prisma/client';
import { ReservationStatus } from '@transcendence/shared';

export interface CancelledUserReservations {
  // CONFIRMED à venir -> CANCELLED : à rembourser (refundIfOrphan)
  cancelledIds: string[];
  // PENDING_PAYMENT -> EXPIRED : intents Stripe à annuler (cancelIntents)
  expiredIds: string[];
}

// Suppression de compte (RGPD) : annule les réservations à venir de l'utilisateur
// et expire celles en attente de paiement. Fonction simple (pas un service) :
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
      arrivalAt: { gt: now },
    },
    data: { status: ReservationStatus.CANCELLED, cancelledAt: now },
    select: { id: true },
  });
  return {
    cancelledIds: cancelled.map((r) => r.id),
    expiredIds: expired.map((r) => r.id),
  };
}
