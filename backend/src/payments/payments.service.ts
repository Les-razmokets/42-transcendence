import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from './stripe.service';
import { Prisma } from '../generated/prisma/client';
import {
  isValidBuyIn,
  PaymentStatus,
  ReservationStatus,
  PAYMENT_CURRENCY,
} from '@transcendence/shared';
import { PAYMENT_DELAY_MS } from '../reservations/reservations.constants';
import Stripe from 'stripe';
import { CasinoPaymentsQueryDto } from './dto/casino-payments-query.dto';
import { casinoDayStart } from '../reservations/casino-day';

// Réservation morte alors que l'argent a été pris : il faut rembourser.
const ORPHAN_STATUSES: ReservationStatus[] = [
  ReservationStatus.EXPIRED,
  ReservationStatus.CANCELLED,
  ReservationStatus.NO_SHOW,
];

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  constructor(
    private readonly prismaService: PrismaService,
    private readonly stripeService: StripeService,
  ) {}
  async createOrUpdate(userId: string, id: string, dto: CreatePaymentDto) {
    const reservation = await this.prismaService.reservation.findFirst({
      where: { id: id, userId: userId },
      include: { payment: true, seat: { include: { table: true } } },
    });
    if (!reservation) throw new NotFoundException('Reservation not found');
    if (reservation.status !== ReservationStatus.PENDING_PAYMENT)
      throw new ConflictException('The reservation is not awaiting payment');
    const expiresAt = new Date(
      reservation.createdAt.getTime() + PAYMENT_DELAY_MS,
    );
    if (new Date() >= expiresAt)
      throw new ConflictException('The payment window has expired');
    if (!isValidBuyIn(dto.amount, reservation.seat.table.bigBlind * 100))
      throw new BadRequestException('Invalid buy-in amount for this table');
    if (reservation.payment) {
      if (
        reservation.payment.status === PaymentStatus.SUCCEEDED ||
        reservation.payment.status === PaymentStatus.REFUNDED
      )
        throw new ConflictException('This reservation is already paid');
      // Stripe refuses to update an intent that is no longer open (paid,
      // processing, canceled): the webhook just has not landed yet -> 409.
      const intent = await this.stripeService.client.paymentIntents
        .update(reservation.payment.stripePaymentIntentId, {
          amount: dto.amount,
        })
        .catch((error: unknown) => {
          if (error instanceof Stripe.errors.StripeInvalidRequestError)
            throw new ConflictException(
              'This payment can no longer be changed',
            );
          throw error;
        });
      // Conditional: a succeeded webhook that landed in between must never
      // be put back to PENDING (it would then never be refunded).
      const { count } = await this.prismaService.payment.updateMany({
        where: {
          id: reservation.payment.id,
          status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
        },
        data: { amount: dto.amount, status: PaymentStatus.PENDING },
      });
      if (count === 0)
        throw new ConflictException('This reservation is already paid');
      return {
        clientSecret: intent.client_secret,
        amount: intent.amount,
        currency: intent.currency,
        expiresAt,
      };
    }
    // The key dedupes concurrent creations for one reservation. Reused with
    // another amount (double submit), Stripe refuses it: same 409 as P2002.
    const intent = await this.stripeService.client.paymentIntents
      .create(
        {
          amount: dto.amount,
          currency: PAYMENT_CURRENCY,
          automatic_payment_methods: { enabled: true },
          metadata: { reservationId: id },
        },
        { idempotencyKey: `pi-${id}` },
      )
      .catch((error: unknown) => {
        if (error instanceof Stripe.errors.StripeIdempotencyError)
          throw new ConflictException(
            'A payment is already in progress for this reservation',
          );
        throw error;
      });
    try {
      await this.prismaService.payment.create({
        data: {
          reservationId: id,
          amount: dto.amount,
          stripePaymentIntentId: intent.id,
        },
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      )
        throw new ConflictException(
          'A payment is already in progress for this reservation',
        );
      throw e;
    }
    return {
      clientSecret: intent.client_secret,
      amount: intent.amount,
      currency: intent.currency,
      expiresAt,
    };
  }

  async handleWebhookEvent(event: Stripe.Event): Promise<void> {
    switch (event.type) {
      case 'payment_intent.succeeded':
        return this.onPaymentSucceeded(event.data.object);
      case 'charge.refunded':
        return this.onChargeRefunded(event.data.object);
      case 'payment_intent.payment_failed':
        return this.onPaymentFailed(event.data.object);
      default:
        this.logger.warn(`Ignored Stripe event ${event.type}`);
    }
  }

  private async onPaymentSucceeded(intent: Stripe.PaymentIntent) {
    const [, reservation] = await this.prismaService.$transaction([
      this.prismaService.payment.updateMany({
        where: {
          stripePaymentIntentId: intent.id,
          status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
        },
        // amount_received: the DB follows what Stripe actually charged, even
        // if createOrUpdate changed the amount without reaching the DB.
        data: {
          status: PaymentStatus.SUCCEEDED,
          paidAt: new Date(),
          amount: intent.amount_received,
        },
      }),
      this.prismaService.reservation.updateMany({
        where: {
          status: ReservationStatus.PENDING_PAYMENT,
          payment: { stripePaymentIntentId: intent.id },
        },
        data: { status: ReservationStatus.CONFIRMED },
      }),
    ]);
    if (reservation.count === 1) return;
    await this.refundIfOrphan({ stripePaymentIntentId: intent.id });
  }

  async refundIfOrphan(where: Prisma.PaymentWhereUniqueInput) {
    const payment = await this.prismaService.payment.findUnique({
      where,
      include: { reservation: true },
    });
    if (!payment) {
      this.logger.log(`No payment for ${JSON.stringify(where)}`);
      return;
    }
    if (payment.status !== PaymentStatus.SUCCEEDED) return;
    const intentId = payment.stripePaymentIntentId;
    if (payment.stripeRefundId) {
      this.logger.log(`Already refunded ${intentId}`);
      return;
    }
    if (!ORPHAN_STATUSES.includes(payment.reservation.status)) {
      this.logger.log(`Already handled ${intentId}`);
      return;
    }
    const refund = await this.stripeService.client.refunds.create(
      { payment_intent: intentId },
      { idempotencyKey: `refund-${intentId}` },
    );
    await this.prismaService.payment.updateMany({
      where: { id: payment.id, stripeRefundId: null },
      data: { stripeRefundId: refund.id },
    });
    this.logger.warn(
      `Refunded ${intentId}: reservation ${payment.reservation.status}`,
    );
  }

  private async onChargeRefunded(charge: Stripe.Charge) {
    if (!charge.refunded) return; // remboursement partiel : on ignore
    const intentId =
      typeof charge.payment_intent === 'string'
        ? charge.payment_intent
        : charge.payment_intent?.id;
    if (!intentId) return;
    const payment = await this.prismaService.payment.findUnique({
      where: { stripePaymentIntentId: intentId },
      select: { id: true, stripeRefundId: true },
    });
    if (!payment) {
      this.logger.log(`Unknown intent ${intentId}`);
      return;
    }
    // A refund made from the Stripe dashboard never went through
    // refundIfOrphan: its id is only known to Stripe.
    const stripeRefundId =
      payment.stripeRefundId ?? (await this.lastRefundId(charge, intentId));
    const now = new Date();
    // Money given back = no chips: a reservation still CONFIRMED is
    // cancelled, so the floor can no longer seat it.
    const [updated, cancelled] = await this.prismaService.$transaction([
      this.prismaService.payment.updateMany({
        where: { id: payment.id, status: PaymentStatus.SUCCEEDED },
        data: {
          status: PaymentStatus.REFUNDED,
          refundedAt: now,
          stripeRefundId,
        },
      }),
      this.prismaService.reservation.updateMany({
        where: {
          status: ReservationStatus.CONFIRMED,
          payment: { id: payment.id },
        },
        data: { status: ReservationStatus.CANCELLED, cancelledAt: now },
      }),
    ]);
    if (cancelled.count === 1)
      this.logger.warn(`Refunded outside the app: cancelled ${intentId}`);
    if (updated.count === 0) this.logger.log(`Already handled ${intentId}`);
  }

  // charge.refunds is not included in the event by default: ask Stripe.
  private async lastRefundId(charge: Stripe.Charge, intentId: string) {
    const fromEvent = charge.refunds?.data[0]?.id;
    if (fromEvent) return fromEvent;
    const { data } = await this.stripeService.client.refunds.list({
      payment_intent: intentId,
      limit: 1,
    });
    return data[0]?.id;
  }

  async refundOrphans(): Promise<number> {
    const orphans = await this.prismaService.payment.findMany({
      where: {
        status: PaymentStatus.SUCCEEDED,
        stripeRefundId: null,
        reservation: { status: { in: ORPHAN_STATUSES } },
      },
      select: { id: true },
    });
    for (const { id } of orphans) {
      try {
        await this.refundIfOrphan({ id });
      } catch (error) {
        this.logger.error(`Refund failed for payment ${id}`, error);
      }
    }
    return orphans.length;
  }

  private async onPaymentFailed(intent: Stripe.PaymentIntent) {
    const { count } = await this.prismaService.payment.updateMany({
      where: {
        stripePaymentIntentId: intent.id,
        status: PaymentStatus.PENDING,
      },
      data: { status: PaymentStatus.FAILED },
    });
    if (count === 0)
      this.logger.log(`Already handled or unknown intent ${intent.id}`);
    else this.logger.log(`payment_failed ${intent.id}`);
  }

  // Called by ReservationsService.expirePendingPayments right after the expiry.
  async cancelIntents(reservationIds: string[]): Promise<number> {
    const payments = await this.prismaService.payment.findMany({
      where: {
        reservationId: { in: reservationIds },
        status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
      },
      select: { id: true, stripePaymentIntentId: true },
    });
    return this.cancelEach(payments);
  }

  // Catch-up (PaymentsScheduler): intents left open because the cancel at
  // expiry failed (Stripe down). Only PENDING: FAILED is also what a
  // successful cancel writes, so including it would re-cancel the same
  // intents forever.
  async cancelExpiredIntents(): Promise<number> {
    const payments = await this.prismaService.payment.findMany({
      where: {
        status: PaymentStatus.PENDING,
        reservation: { status: ReservationStatus.EXPIRED },
      },
      select: { id: true, stripePaymentIntentId: true },
    });
    return this.cancelEach(payments);
  }

  // Best effort, one by one: a failure is logged and does not stop the others.
  // A payment that succeeded in between makes Stripe refuse the cancel, and
  // the webhook refunds it.
  private async cancelEach(
    payments: { id: string; stripePaymentIntentId: string }[],
  ): Promise<number> {
    let cancelled = 0;
    for (const { id, stripePaymentIntentId } of payments) {
      try {
        await this.stripeService.client.paymentIntents.cancel(
          stripePaymentIntentId,
        );
        await this.prismaService.payment.updateMany({
          where: {
            id,
            status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
          },
          data: { status: PaymentStatus.FAILED },
        });
        cancelled++;
      } catch (error) {
        this.logger.warn(`Could not cancel ${stripePaymentIntentId}`, error);
      }
    }
    return cancelled;
  }

  findMine(userId: string) {
    return this.prismaService.payment.findMany({
      where: { reservation: { userId } },
      include: {
        reservation: {
          select: {
            id: true,
            arrivalAt: true,
            status: true,
            seat: {
              select: {
                seatNumber: true,
                table: {
                  select: {
                    id: true,
                    name: true,
                    casino: { select: { id: true, name: true } },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findForCasino(casinoId: string, query: CasinoPaymentsQueryDto) {
    // Casino days (05:00 Paris), like the floor list, not UTC days.
    const from = query.from ? casinoDayStart(query.from) : undefined;
    const to = query.to ? casinoDayStart(query.to, 1) : undefined;
    if (from && to && from >= to)
      throw new BadRequestException('`from` must be before or equal to `to`');

    const where: Prisma.PaymentWhereInput = {
      reservation: { seat: { table: { casinoId } } },
      status: query.status,
      createdAt: { gte: from, lt: to },
    };

    const [items, sums, refundPending] = await Promise.all([
      this.prismaService.payment.findMany({
        where,
        include: {
          reservation: {
            select: {
              id: true,
              arrivalAt: true,
              status: true,
              user: { select: { pseudo: true } },
              seat: {
                select: {
                  seatNumber: true,
                  table: { select: { id: true, name: true } },
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prismaService.payment.groupBy({
        by: ['status'],
        where,
        _sum: { amount: true },
      }),
      // Refund sent to Stripe, charge.refunded not received yet.
      this.prismaService.payment.aggregate({
        where: {
          AND: [
            where,
            { status: PaymentStatus.SUCCEEDED, stripeRefundId: { not: null } },
          ],
        },
        _sum: { amount: true },
      }),
    ]);
    const sumOf = (status: PaymentStatus) =>
      sums.find((s) => s.status === status)?._sum.amount ?? 0;
    return {
      items,
      totals: {
        // money actually charged: a refunded payment was collected first
        collected:
          sumOf(PaymentStatus.SUCCEEDED) + sumOf(PaymentStatus.REFUNDED),
        // includes refunds already sent but not yet confirmed by the webhook
        refunded:
          sumOf(PaymentStatus.REFUNDED) + (refundPending._sum.amount ?? 0),
      },
    };
  }
}
