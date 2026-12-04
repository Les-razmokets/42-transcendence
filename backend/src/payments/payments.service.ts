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
import { PAYMENT_DELAY_MS } from '../reservations/reservations.service';
import Stripe from 'stripe';
import { CasinoPaymentsQueryDto } from './dto/casino-payments-query.dto';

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
      const intent = await this.stripeService.client.paymentIntents.update(
        reservation.payment.stripePaymentIntentId,
        { amount: dto.amount },
      );
      await this.prismaService.payment.update({
        where: { id: reservation.payment.id },
        data: { amount: dto.amount, status: PaymentStatus.PENDING },
      });
      return {
        clientSecret: intent.client_secret,
        amount: intent.amount,
        currency: intent.currency,
        expiresAt,
      };
    }
    const intent = await this.stripeService.client.paymentIntents.create(
      {
        amount: dto.amount,
        currency: PAYMENT_CURRENCY,
        automatic_payment_methods: { enabled: true },
        metadata: { reservationId: id },
      },
      { idempotencyKey: `pi-${id}` },
    );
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
        data: { status: PaymentStatus.SUCCEEDED, paidAt: new Date() },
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
    const { count } = await this.prismaService.payment.updateMany({
      where: {
        stripePaymentIntentId: intentId,
        status: PaymentStatus.SUCCEEDED,
      },
      data: { status: PaymentStatus.REFUNDED, refundedAt: new Date() },
    });
    if (count === 0) this.logger.log('Already handled or unknown');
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

  async cancelIntents(reservationIds: string[]): Promise<number> {
    const payments = await this.prismaService.payment.findMany({
      where: {
        reservationId: { in: reservationIds },
        status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
      },
      select: { id: true, stripePaymentIntentId: true },
    });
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
    const DAY_MS = 24 * 60 * 60 * 1000;
    const from = query.from ? new Date(`${query.from}T00:00:00Z`) : undefined;
    const to = query.to
      ? new Date(new Date(`${query.to}T00:00:00Z`).getTime() + DAY_MS)
      : undefined;
    if (from && to && from >= to)
      throw new BadRequestException('`from` must be before or equal to `to`');

    const where: Prisma.PaymentWhereInput = {
      reservation: { seat: { table: { casinoId } } },
      status: query.status,
      createdAt: { gte: from, lt: to },
    };

    const [items, sums] = await Promise.all([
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
    ]);
    const sumOf = (status: PaymentStatus) =>
      sums.find((s) => s.status === status)?._sum.amount ?? 0;
    return {
      items,
      totals: {
        // money actually charged: a refunded payment was collected first
        collected:
          sumOf(PaymentStatus.SUCCEEDED) + sumOf(PaymentStatus.REFUNDED),
        refunded: sumOf(PaymentStatus.REFUNDED),
      },
    };
  }
}
