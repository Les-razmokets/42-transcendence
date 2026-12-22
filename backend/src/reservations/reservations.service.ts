import {
  Injectable,
  ConflictException,
  BadRequestException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { CreateReservationDto } from './dto/create-reservation.dto';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../generated/prisma/client';
import { isCasinoClosed, casinoDay } from './casino-day';
import {
  SeatStatus,
  ReservationStatus,
  TableStatus,
} from '@transcendence/shared';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DOMAIN_EVENTS } from '../common/domain-events';
import { PaymentsService } from '../payments/payments.service';
import { PAYMENT_DELAY_MS } from './reservations.constants';
import { ReservationsChangedEvent } from '../common/domain-events';

const NO_SHOW_DELAY_MS = 30 * 60 * 1000;
const ACTIVE_RESERVATION_STATUSES = [
  ReservationStatus.PENDING_PAYMENT,
  ReservationStatus.CONFIRMED,
  ReservationStatus.SEATED,
];

@Injectable()
export class ReservationsService {
  private readonly logger = new Logger(ReservationsService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly events: EventEmitter2,
    private readonly paymentsService: PaymentsService,
  ) {}
  // Crée une réservation en attente de paiement après avoir verrouillé et
  // vérifié la place. Les conflits d'index unique (place ou joueur déjà pris)
  // deviennent des 409.
  async create(userId: string, dto: CreateReservationDto) {
    if (isCasinoClosed(dto.arrivalAt)) {
      throw new BadRequestException(
        'Casinos are closed between 5:00 and 8:00 (Paris time)',
      );
    }
    // Pendant la fermeture (5h-8h), les statuts table/place datent encore de la nuit :
    // ils ne disent rien de la journée qui commence
    const now = new Date();
    const isToday =
      !isCasinoClosed(now) && casinoDay(dto.arrivalAt) === casinoDay(now);
    let reservation;
    try {
      reservation = await this.prismaService.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Seat" WHERE id = ${dto.seatId} FOR UPDATE`;
        await this.assertSeatAvailable(tx, dto.seatId, isToday);
        return tx.reservation.create({
          data: {
            userId: userId,
            seatId: dto.seatId,
            arrivalAt: dto.arrivalAt,
            status: ReservationStatus.PENDING_PAYMENT,
          },
        });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') {
          const indexName = this.getConstraintIndex(error);
          if (indexName === 'Reservation_active_seat_key')
            throw new ConflictException(
              'This seat already has an active reservation',
            );
          if (indexName === 'Reservation_active_user_key')
            throw new ConflictException(
              'This user already has an active reservation',
            );
          throw new ConflictException(
            'This reservation conflicts with an existing one',
          );
        }
        if (error.code === 'P2003') {
          this.logger.warn(
            `Reservation foreign key violation (userId=${userId}, seatId=${dto.seatId})`,
          );
          throw new BadRequestException(
            'The selected seat or your account is no longer available',
          );
        }
      }
      throw error;
    }
    this.notifyChanged([reservation.id]);
    return reservation;
  }

  // Liste les réservations d'un joueur, de l'arrivée la plus tardive à la plus
  // ancienne.
  findAllForUser(userId: string) {
    return this.prismaService.reservation.findMany({
      where: { userId },
      orderBy: { arrivalAt: 'desc' },
    });
  }

  // Annule une réservation confirmée avant l'heure d'arrivée, puis lance le
  // remboursement. Si Stripe échoue, l'annulation reste valable et le cron
  // réessaie.
  async cancel(userId: string, reservationId: string) {
    const reservation = await this.prismaService.reservation.findFirst({
      where: { id: reservationId, userId },
    });
    const now = new Date();
    if (!reservation) throw new NotFoundException('Reservation not found');
    if (reservation.status !== ReservationStatus.CONFIRMED)
      throw new ConflictException(
        'Only a confirmed reservation can be cancelled',
      );
    if (now >= reservation.arrivalAt)
      throw new ConflictException('The arrival time has passed');
    const cancelled = await this.prismaService.reservation
      .update({
        // status and arrival time re-checked atomically: the row may have
        // changed, or arrival time passed, since the findFirst above
        where: {
          id: reservationId,
          status: ReservationStatus.CONFIRMED,
          arrivalAt: { gt: now },
        },
        data: { status: ReservationStatus.CANCELLED, cancelledAt: now },
      })
      .catch((error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2025'
        )
          throw new ConflictException(
            'The reservation changed and can no longer be cancelled',
          );
        throw error;
      });
    this.notifyChanged([reservationId]);
    // Full refund. If Stripe fails, the cancellation still stands:
    // PaymentsScheduler retries within 5 minutes.
    try {
      await this.paymentsService.refundIfOrphan({ reservationId });
    } catch (error) {
      this.logger.error(
        `Refund failed for reservation ${reservationId}`,
        error,
      );
    }
    return cancelled;
  }

  // Passe en EXPIRED les réservations non payées dans le délai et annule leurs
  // intents Stripe. Renvoie le nombre de réservations expirées.
  async expirePendingPayments() {
    const expired = await this.prismaService.reservation.updateManyAndReturn({
      where: {
        status: ReservationStatus.PENDING_PAYMENT,
        createdAt: { lte: new Date(Date.now() - PAYMENT_DELAY_MS) },
      },
      data: { status: ReservationStatus.EXPIRED },
      select: { id: true },
    });
    if (expired.length > 0) {
      this.notifyChanged(expired.map((r) => r.id));
      try {
        await this.paymentsService.cancelIntents(expired.map((r) => r.id));
      } catch (error) {
        this.logger.error('Failed to cancel payment intents', error);
      }
    }
    return expired.length;
  }

  // Passe en NO_SHOW les réservations confirmées dont l'heure d'arrivée est
  // dépassée de plus du délai toléré. Renvoie leur nombre.
  async expireNoShows() {
    const expired = await this.prismaService.reservation.updateManyAndReturn({
      where: {
        status: ReservationStatus.CONFIRMED,
        arrivalAt: { lte: new Date(Date.now() - NO_SHOW_DELAY_MS) },
      },
      data: { status: ReservationStatus.NO_SHOW },
      select: { id: true },
    });
    if (expired.length > 0) this.notifyChanged(expired.map((r) => r.id));
    return expired.length;
  }

  // Clôture la journée : termine les réservations SEATED, libère les places
  // occupées et prévient les clients.
  async closeCasinoDay(closedAt = new Date()) {
    const [reservationsResult, seatsResult] =
      await this.prismaService.$transaction([
        this.prismaService.reservation.updateMany({
          where: { status: ReservationStatus.SEATED },
          data: { status: ReservationStatus.COMPLETED, leftAt: closedAt },
        }),
        this.prismaService.seat.updateMany({
          where: { status: SeatStatus.OCCUPIED },
          data: { status: SeatStatus.FREE },
        }),
      ]);
    this.events.emit(DOMAIN_EVENTS.CASINO_DAY_RESET);
    return { completed: reservationsResult.count, freed: seatsResult.count };
  }

  // Liste les réservations actives d'un casino pour une journée casino
  // (aujourd'hui par défaut). La requête prend une plage large, puis casinoDay
  // filtre précisément.
  async findForFloor(casinoId: string, day?: string) {
    const target = day ?? casinoDay(new Date());
    const start = new Date(`${target}T00:00:00Z`);
    const end = new Date(start.getTime() + 30 * 60 * 60 * 1000);
    const reservations = await this.prismaService.reservation.findMany({
      where: {
        seat: { table: { casinoId } },
        status: { in: ACTIVE_RESERVATION_STATUSES },
        arrivalAt: { gte: start, lt: end },
      },
      include: {
        user: { select: { pseudo: true } },
        seat: {
          select: {
            seatNumber: true,
            table: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { arrivalAt: 'asc' },
    });
    const filtered = reservations.filter(
      (r) => casinoDay(r.arrivalAt) === target,
    );
    return filtered;
  }

  // Départ du joueur : passe la réservation de SEATED à COMPLETED et libère la
  // place, dans la même transaction.
  async updateLeavedForFloor(casinoId: string, id: string) {
    const reservation = await this.prismaService.reservation.findFirst({
      where: { seat: { table: { casinoId } }, id },
    });
    if (!reservation) throw new NotFoundException('No reservations found');
    if (reservation.status !== ReservationStatus.SEATED)
      throw new ConflictException(
        'The reservation is not currently active (expected status: SEATED)',
      );
    const updated = await this.prismaService.$transaction(async (tx) => {
      const { count } = await tx.reservation.updateMany({
        where: { id, status: ReservationStatus.SEATED },
        data: { status: ReservationStatus.COMPLETED, leftAt: new Date() },
      });
      if (count === 0)
        throw new ConflictException(
          'The reservation has been changed in the meantime',
        );
      await tx.seat.update({
        where: { id: reservation.seatId },
        data: { status: SeatStatus.FREE },
      });
      return tx.reservation.findUniqueOrThrow({ where: { id } });
    });
    this.notifyChanged([id]);
    return updated;
  }

  // Arrivée du joueur : passe la réservation du jour en SEATED et la place en
  // OCCUPIED. Refuse (409) si la table n'est pas ouverte ou si la place n'est
  // pas libre.
  async updateSeatedForFloor(casinoId: string, id: string) {
    const reservation = await this.prismaService.reservation.findFirst({
      where: { seat: { table: { casinoId } }, id },
      include: { seat: { include: { table: { select: { status: true } } } } },
    });
    if (!reservation) throw new NotFoundException('No reservations found');
    if (reservation.status !== ReservationStatus.CONFIRMED)
      throw new ConflictException(
        'The reservation is not currently confirmed (expected status: CONFIRMED)',
      );
    if (casinoDay(reservation.arrivalAt) !== casinoDay(new Date()))
      throw new ConflictException('The reservation is not confirmed for today');
    if (reservation.seat.table.status !== TableStatus.OPEN)
      throw new ConflictException('This table is not open');
    if (reservation.seat.status !== SeatStatus.FREE)
      throw new ConflictException('Seat already occupied');
    const updated = await this.prismaService.$transaction(async (tx) => {
      const { count } = await tx.reservation.updateMany({
        where: { id, status: ReservationStatus.CONFIRMED },
        data: { status: ReservationStatus.SEATED, seatedAt: new Date() },
      });
      if (count === 0)
        throw new ConflictException(
          'The reservation has been changed in the meantime',
        );
      const { count: countSeat } = await tx.seat.updateMany({
        where: {
          id: reservation.seatId,
          status: SeatStatus.FREE,
          table: { status: TableStatus.OPEN },
        },
        data: { status: SeatStatus.OCCUPIED },
      });
      if (countSeat === 0)
        throw new ConflictException(
          'The seat status has been changed in the meantime',
        );
      return tx.reservation.findFirstOrThrow({ where: { id } });
    });
    this.notifyChanged([id]);
    return updated;
  }

  // Passe une réservation confirmée en NO_SHOW, seulement une fois l'heure
  // d'arrivée passée.
  async updateNotShowedForFloor(casinoId: string, id: string) {
    const reservation = await this.prismaService.reservation.findFirst({
      where: { seat: { table: { casinoId } }, id },
    });
    if (!reservation) throw new NotFoundException('No reservations found');
    if (reservation.status !== ReservationStatus.CONFIRMED)
      throw new ConflictException(
        'The reservation is not currently confirmed (expected status: CONFIRMED)',
      );
    if (reservation.arrivalAt > new Date())
      throw new ConflictException('Arrival time not reached yet');
    const updated = await this.prismaService.$transaction(async (tx) => {
      const { count } = await tx.reservation.updateMany({
        where: { id, status: ReservationStatus.CONFIRMED },
        data: { status: ReservationStatus.NO_SHOW },
      });
      if (count === 0)
        throw new ConflictException(
          'The reservation has been changed in the meantime',
        );
      return tx.reservation.findFirstOrThrow({ where: { id } });
    });
    this.notifyChanged([id]);
    return updated;
  }

  // Vérifie que la place existe encore ; pour une arrivée aujourd'hui, la table
  // doit aussi être ouverte et la place libre.
  private async assertSeatAvailable(
    client: Prisma.TransactionClient,
    seatId: string,
    isToday: boolean,
  ) {
    const seat = await client.seat.findFirst({
      where: {
        id: seatId,
        deletedAt: null,
        table: { deletedAt: null, casino: { deletedAt: null } },
      },
      select: { table: { select: { status: true } }, status: true },
    });
    if (!seat) {
      throw new BadRequestException(`Seat with ID ${seatId} not found`);
    }
    if (seat.table.status !== TableStatus.OPEN && isToday) {
      throw new ConflictException('This table is not open');
    }
    if (seat.status !== SeatStatus.FREE && isToday) {
      throw new ConflictException('This seat is already occupied');
    }
  }

  // Retrouve dans l'erreur Prisma le nom de l'index unique violé.
  private getConstraintIndex(
    error: Prisma.PrismaClientKnownRequestError,
  ): string | undefined {
    const meta = error.meta as {
      driverAdapterError?: {
        cause?: {
          constraint?: {
            index?: string;
          };
        };
      };
    };

    return meta?.driverAdapterError?.cause?.constraint?.index;
  }

  // Signale que ces réservations ont changé, pour rafraîchir les clients
  // WebSocket.
  private notifyChanged(reservationIds: string[]) {
    this.events.emit(DOMAIN_EVENTS.RESERVATIONS_CHANGED, {
      reservationIds,
    } satisfies ReservationsChangedEvent);
  }
}
