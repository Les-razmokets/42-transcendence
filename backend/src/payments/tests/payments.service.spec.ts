import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type Stripe from 'stripe';
import { PaymentStatus, ReservationStatus } from '@transcendence/shared';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PAYMENT_DELAY_MS } from '../../reservations/reservations.service';
import { PaymentsService } from '../payments.service';
import { StripeService } from '../stripe.service';

// Pure unit test: Prisma and Stripe are mocked, no DB and no network.
// Table bigBlind = 2 (units) -> 200 centimes -> buy-in 10000..30000, step 1000.
describe('PaymentsService.createOrUpdate', () => {
  const USER_ID = 'user-1';
  const RES_ID = 'res-1';

  const prisma = {
    reservation: { findFirst: jest.fn() },
    payment: { create: jest.fn(), update: jest.fn() },
  };
  const paymentIntents = { create: jest.fn(), update: jest.fn() };
  const stripe = { client: { paymentIntents } };

  let service: PaymentsService;

  const reservation = (overrides: Record<string, unknown> = {}) => ({
    id: RES_ID,
    userId: USER_ID,
    status: ReservationStatus.PENDING_PAYMENT,
    createdAt: new Date(),
    payment: null,
    seat: { table: { bigBlind: 2 } },
    ...overrides,
  });

  const intent = (amount: number) => ({
    id: 'pi_test',
    client_secret: 'pi_test_secret_abc',
    amount,
    currency: 'chf',
  });

  beforeEach(async () => {
    jest.resetAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        PaymentsService,
        { provide: PrismaService, useValue: prisma },
        { provide: StripeService, useValue: stripe },
      ],
    }).compile();
    service = moduleRef.get(PaymentsService);
  });

  const expectNoSideEffects = () => {
    expect(paymentIntents.create).not.toHaveBeenCalled();
    expect(paymentIntents.update).not.toHaveBeenCalled();
    expect(prisma.payment.create).not.toHaveBeenCalled();
    expect(prisma.payment.update).not.toHaveBeenCalled();
  };

  describe('guards', () => {
    it('404 when the reservation does not exist or is not the caller’s', async () => {
      prisma.reservation.findFirst.mockResolvedValue(null);

      await expect(
        service.createOrUpdate(USER_ID, RES_ID, { amount: 10000 }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.reservation.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: RES_ID, userId: USER_ID } }),
      );
      expectNoSideEffects();
    });

    it.each([
      ReservationStatus.CONFIRMED,
      ReservationStatus.CANCELLED,
      ReservationStatus.EXPIRED,
      ReservationStatus.SEATED,
    ])('409 when the reservation is %s', async (status) => {
      prisma.reservation.findFirst.mockResolvedValue(reservation({ status }));

      await expect(
        service.createOrUpdate(USER_ID, RES_ID, { amount: 10000 }),
      ).rejects.toThrow(ConflictException);
      expectNoSideEffects();
    });

    it('409 when the payment window has expired', async () => {
      prisma.reservation.findFirst.mockResolvedValue(
        reservation({
          createdAt: new Date(Date.now() - PAYMENT_DELAY_MS - 1000),
        }),
      );

      await expect(
        service.createOrUpdate(USER_ID, RES_ID, { amount: 10000 }),
      ).rejects.toThrow('The payment window has expired');
      expectNoSideEffects();
    });

    it.each([
      [5000, 'under the minimum'],
      [9000, 'just under the minimum'],
      [31000, 'over the maximum'],
      [10500, 'off the step'],
    ])('400 for %i (%s)', async (amount) => {
      prisma.reservation.findFirst.mockResolvedValue(reservation());

      await expect(
        service.createOrUpdate(USER_ID, RES_ID, { amount }),
      ).rejects.toThrow(BadRequestException);
      expectNoSideEffects();
    });

    it.each([PaymentStatus.SUCCEEDED, PaymentStatus.REFUNDED])(
      '409 when the existing payment is %s',
      async (status) => {
        prisma.reservation.findFirst.mockResolvedValue(
          reservation({
            payment: { id: 'pay-1', status, stripePaymentIntentId: 'pi_test' },
          }),
        );

        await expect(
          service.createOrUpdate(USER_ID, RES_ID, { amount: 10000 }),
        ).rejects.toThrow('This reservation is already paid');
        expectNoSideEffects();
      },
    );
  });

  describe('no payment yet: creates the PaymentIntent', () => {
    it.each([10000, 20000, 30000])('accepts %i', async (amount) => {
      const res = reservation();
      prisma.reservation.findFirst.mockResolvedValue(res);
      paymentIntents.create.mockResolvedValue(intent(amount));
      prisma.payment.create.mockResolvedValue({});

      const result = await service.createOrUpdate(USER_ID, RES_ID, {
        amount,
      });

      expect(paymentIntents.create).toHaveBeenCalledWith(
        expect.objectContaining({
          amount,
          currency: 'chf',
          metadata: { reservationId: RES_ID },
        }),
        { idempotencyKey: `pi-${RES_ID}` },
      );
      expect(prisma.payment.create).toHaveBeenCalledWith({
        data: {
          reservationId: RES_ID,
          amount,
          stripePaymentIntentId: 'pi_test',
        },
      });
      expect(paymentIntents.update).not.toHaveBeenCalled();
      expect(result).toEqual({
        clientSecret: 'pi_test_secret_abc',
        amount,
        currency: 'chf',
        expiresAt: new Date(res.createdAt.getTime() + PAYMENT_DELAY_MS),
      });
    });

    it('409 when a concurrent request already created the payment (P2002)', async () => {
      prisma.reservation.findFirst.mockResolvedValue(reservation());
      paymentIntents.create.mockResolvedValue(intent(10000));
      prisma.payment.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: 'test',
        }),
      );

      await expect(
        service.createOrUpdate(USER_ID, RES_ID, { amount: 10000 }),
      ).rejects.toThrow(ConflictException);
    });

    it('rethrows any other database error', async () => {
      prisma.reservation.findFirst.mockResolvedValue(reservation());
      paymentIntents.create.mockResolvedValue(intent(10000));
      const dbError = new Error('connection lost');
      prisma.payment.create.mockRejectedValue(dbError);

      await expect(
        service.createOrUpdate(USER_ID, RES_ID, { amount: 10000 }),
      ).rejects.toBe(dbError);
    });
  });

  describe('existing payment: updates the same PaymentIntent', () => {
    it.each([PaymentStatus.PENDING, PaymentStatus.FAILED])(
      'from %s: new amount on Stripe and in DB, status back to PENDING',
      async (status) => {
        prisma.reservation.findFirst.mockResolvedValue(
          reservation({
            payment: {
              id: 'pay-1',
              status,
              stripePaymentIntentId: 'pi_existing',
            },
          }),
        );
        paymentIntents.update.mockResolvedValue(intent(20000));
        prisma.payment.update.mockResolvedValue({});

        const result = await service.createOrUpdate(USER_ID, RES_ID, {
          amount: 20000,
        });

        expect(paymentIntents.update).toHaveBeenCalledWith('pi_existing', {
          amount: 20000,
        });
        expect(prisma.payment.update).toHaveBeenCalledWith({
          where: { id: 'pay-1' },
          data: { amount: 20000, status: PaymentStatus.PENDING },
        });
        expect(paymentIntents.create).not.toHaveBeenCalled();
        expect(prisma.payment.create).not.toHaveBeenCalled();
        expect(result).toMatchObject({
          clientSecret: 'pi_test_secret_abc',
          amount: 20000,
        });
      },
    );
  });
});

// Webhook side: only the DB writes matter, Stripe is not called.
// $transaction is mocked to return the two updateMany counts directly.
describe('PaymentsService.handleWebhookEvent', () => {
  const PI_ID = 'pi_webhook';

  const prisma = {
    $transaction: jest.fn(),
    payment: { updateMany: jest.fn() },
    reservation: { updateMany: jest.fn() },
  };

  let service: PaymentsService;
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  const event = (type: string, id = PI_ID) =>
    ({ type, data: { object: { id } } }) as unknown as Stripe.Event;

  // payment count, reservation count, as returned by the $transaction.
  const counts = (payment: number, reservation: number) =>
    prisma.$transaction.mockResolvedValue([
      { count: payment },
      { count: reservation },
    ]);

  beforeEach(async () => {
    jest.resetAllMocks();
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const moduleRef = await Test.createTestingModule({
      providers: [
        PaymentsService,
        { provide: PrismaService, useValue: prisma },
        { provide: StripeService, useValue: {} },
      ],
    }).compile();
    service = moduleRef.get(PaymentsService);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('payment_intent.succeeded', () => {
    it('confirms the reservation and marks the payment SUCCEEDED in one transaction', async () => {
      counts(1, 1);

      await service.handleWebhookEvent(event('payment_intent.succeeded'));

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.payment.updateMany).toHaveBeenCalledWith({
        where: { stripePaymentIntentId: PI_ID, status: PaymentStatus.PENDING },
        data: { status: PaymentStatus.SUCCEEDED, paidAt: expect.any(Date) },
      });
      expect(prisma.reservation.updateMany).toHaveBeenCalledWith({
        where: {
          status: ReservationStatus.PENDING_PAYMENT,
          payment: { stripePaymentIntentId: PI_ID },
        },
        data: { status: ReservationStatus.CONFIRMED },
      });
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('is a no-op on a replayed or unknown intent (both counts 0)', async () => {
      counts(0, 0);

      await expect(
        service.handleWebhookEvent(event('payment_intent.succeeded')),
      ).resolves.toBeUndefined();

      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('Already handled'),
      );
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('warns "refund needed" when the reservation is no longer pending (expired)', async () => {
      counts(1, 0);

      await service.handleWebhookEvent(event('payment_intent.succeeded'));

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('refund needed'),
      );
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining(PI_ID));
    });

    it('propagates a DB error so Stripe retries the event', async () => {
      prisma.$transaction.mockRejectedValue(new Error('db down'));

      await expect(
        service.handleWebhookEvent(event('payment_intent.succeeded')),
      ).rejects.toThrow('db down');
    });
  });

  describe('other events', () => {
    it.each(['payment_intent.payment_failed', 'charge.refunded'])(
      '%s does not touch the DB',
      async (type) => {
        await service.handleWebhookEvent(event(type));

        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(prisma.payment.updateMany).not.toHaveBeenCalled();
        expect(prisma.reservation.updateMany).not.toHaveBeenCalled();
      },
    );

    it('logs payment_failed with the intent id', async () => {
      await service.handleWebhookEvent(event('payment_intent.payment_failed'));

      expect(logSpy).toHaveBeenCalledWith(`payment_failed ${PI_ID}`);
    });

    it('warns on an event type it does not handle', async () => {
      await service.handleWebhookEvent(event('charge.refunded'));

      expect(warnSpy).toHaveBeenCalledWith(
        'Ignored Stripe event charge.refunded',
      );
    });
  });
});
