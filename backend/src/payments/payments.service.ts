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
      case 'payment_intent.payment_failed':
        // Stripe permet de réessayer sur le même PaymentIntent :
        // on ne touche à rien, la réservation expirera seule si besoin.
        this.logger.log(`payment_failed ${event.data.object.id}`);
        return;
      default:
        this.logger.warn(`Ignored Stripe event ${event.type}`);
    }
  }

  private async onPaymentSucceeded(intent: Stripe.PaymentIntent) {
    const [payment, reservation] = await this.prismaService.$transaction([
      this.prismaService.payment.updateMany({
        where: {
          stripePaymentIntentId: intent.id,
          status: PaymentStatus.PENDING,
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
    if (payment.count === 0) {
      this.logger.log(`Already handled or unknown intent ${intent.id}`);
      return;
    }
    if (reservation.count === 0)
      this.logger.warn(
        `Payment ${intent.id} succeeded but reservation is no longer pending: refund needed`,
      );
  }
}
