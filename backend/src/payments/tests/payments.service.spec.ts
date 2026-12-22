import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import Stripe from 'stripe';
import { PaymentStatus, ReservationStatus } from '@transcendence/shared';
import { DOMAIN_EVENTS } from '../../common/domain-events';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { PAYMENT_DELAY_MS } from '../../reservations/reservations.constants';
import { PaymentsService } from '../payments.service';
import { StripeService } from '../stripe.service';

const events = { emit: jest.fn() };

// Pure unit test: Prisma and Stripe are mocked, no DB and no network.
// Table bigBlind = 2 (units) -> 200 centimes -> buy-in 10000..30000, step 1000.
describe('PaymentsService.createOrUpdate', () => {
  const USER_ID = 'user-1';
  const RES_ID = 'res-1';

  const prisma = {
    reservation: { findFirst: jest.fn() },
    payment: { create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  };
  const paymentIntents = { create: jest.fn(), update: jest.fn() };
  const stripe = { client: { paymentIntents } };

  let service: PaymentsService;

  // Fabrique une réservation en attente de paiement, modifiable via overrides.
  const reservation = (overrides: Record<string, unknown> = {}) => ({
    id: RES_ID,
    userId: USER_ID,
    status: ReservationStatus.PENDING_PAYMENT,
    createdAt: new Date(),
    payment: null,
    seat: { table: { bigBlind: 2 } },
    ...overrides,
  });

  // Fabrique un PaymentIntent Stripe minimal du montant donné.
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
        { provide: EventEmitter2, useValue: events },
      ],
    }).compile();
    service = moduleRef.get(PaymentsService);
  });

  // Vérifie que ni Stripe ni la base n'ont été appelés pour écrire un paiement.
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
        prisma.payment.updateMany.mockResolvedValue({ count: 1 });

        const result = await service.createOrUpdate(USER_ID, RES_ID, {
          amount: 20000,
        });

        expect(paymentIntents.update).toHaveBeenCalledWith('pi_existing', {
          amount: 20000,
        });
        // conditional: never overwrites a payment the webhook just confirmed
        expect(prisma.payment.updateMany).toHaveBeenCalledWith({
          where: {
            id: 'pay-1',
            status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
          },
          data: { amount: 20000, status: PaymentStatus.PENDING },
        });
        expect(prisma.payment.update).not.toHaveBeenCalled();
        expect(paymentIntents.create).not.toHaveBeenCalled();
        expect(prisma.payment.create).not.toHaveBeenCalled();
        expect(result).toMatchObject({
          clientSecret: 'pi_test_secret_abc',
          amount: 20000,
        });
      },
    );

    // Simule une réservation qui a déjà un paiement PENDING.
    const existing = () =>
      prisma.reservation.findFirst.mockResolvedValue(
        reservation({
          payment: {
            id: 'pay-1',
            status: PaymentStatus.PENDING,
            stripePaymentIntentId: 'pi_existing',
          },
        }),
      );

    // Review fix 1: the webhook confirms the payment between the Stripe
    // update and the DB write -> 409, and the SUCCEEDED row is left alone.
    it('409 when the payment was confirmed in between (never back to PENDING)', async () => {
      existing();
      paymentIntents.update.mockResolvedValue(intent(20000));
      prisma.payment.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.createOrUpdate(USER_ID, RES_ID, { amount: 20000 }),
      ).rejects.toThrow(
        new ConflictException('This reservation is already paid'),
      );
    });

    // Review fix 2: intent already paid but webhook not landed yet ->
    // Stripe refuses the update -> 409, not 500. DB untouched.
    it('409 when Stripe refuses the update (intent no longer open)', async () => {
      existing();
      paymentIntents.update.mockRejectedValue(
        new Stripe.errors.StripeInvalidRequestError({
          message: 'This PaymentIntent cannot be updated: status succeeded',
          code: 'payment_intent_unexpected_state',
        }),
      );

      await expect(
        service.createOrUpdate(USER_ID, RES_ID, { amount: 20000 }),
      ).rejects.toThrow(
        new ConflictException('This payment can no longer be changed'),
      );
      expect(prisma.payment.updateMany).not.toHaveBeenCalled();
    });

    it('other Stripe errors on update are not hidden behind a 409', async () => {
      existing();
      const down = new Stripe.errors.StripeConnectionError({
        message: 'network down',
      });
      paymentIntents.update.mockRejectedValue(down);

      await expect(
        service.createOrUpdate(USER_ID, RES_ID, { amount: 20000 }),
      ).rejects.toBe(down);
    });
  });

  // Review fix 3: double submit with two amounts before the Payment row
  // exists -> same idempotency key, other params -> Stripe refuses.
  describe('concurrent creation', () => {
    it('409 when Stripe rejects the reused idempotency key', async () => {
      prisma.reservation.findFirst.mockResolvedValue(reservation());
      paymentIntents.create.mockRejectedValue(
        new Stripe.errors.StripeIdempotencyError({
          message:
            'Keys for idempotent requests can only be used with the same parameters',
        }),
      );

      await expect(
        service.createOrUpdate(USER_ID, RES_ID, { amount: 20000 }),
      ).rejects.toThrow(
        new ConflictException(
          'A payment is already in progress for this reservation',
        ),
      );
      expect(prisma.payment.create).not.toHaveBeenCalled();
    });
  });
});

// Webhook side: Prisma and Stripe mocked. $transaction is mocked to return
// the result of its two updates directly.
describe('PaymentsService.handleWebhookEvent', () => {
  const PI_ID = 'pi_webhook';

  const prisma = {
    $transaction: jest.fn(),
    payment: {
      updateMany: jest.fn(),
      updateManyAndReturn: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    reservation: { updateMany: jest.fn() },
  };
  const refunds = { create: jest.fn(), list: jest.fn() };
  const paymentIntents = { cancel: jest.fn() };
  const stripe = { client: { refunds, paymentIntents } };

  let service: PaymentsService;
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  // Fabrique un événement Stripe du type donné.
  const event = (type: string, object: Record<string, unknown>) =>
    ({ type, data: { object } }) as unknown as Stripe.Event;
  // Événement Stripe d'un paiement réussi de 500 CHF.
  const succeeded = () =>
    event('payment_intent.succeeded', { id: PI_ID, amount_received: 50000 });

  // payment count, reservation count, as returned by the $transaction.
  const counts = (payment: number, reservation: number) =>
    prisma.$transaction.mockResolvedValue([
      { count: payment },
      { count: reservation },
    ]);

  // payment_intent.succeeded: the updated payments are returned, not counted.
  const paid = (payment: 0 | 1, reservation: number) =>
    prisma.$transaction.mockResolvedValue([
      payment ? [{ reservationId: 'res-1' }] : [],
      { count: reservation },
    ]);

  // Vérifie que le signal reservations changed a été émis exactement `times`
  // fois.
  const expectSignals = (times: number) =>
    expect(events.emit.mock.calls).toEqual(
      Array.from({ length: times }, () => [
        DOMAIN_EVENTS.RESERVATIONS_CHANGED,
        { reservationIds: ['res-1'] },
      ]),
    );

  // The Payment row as findUnique returns it (include: { reservation }).
  const storedPayment = (
    reservationStatus: ReservationStatus,
    stripeRefundId: string | null = null,
    status: PaymentStatus = PaymentStatus.SUCCEEDED,
  ) =>
    prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      reservationId: 'res-1',
      stripePaymentIntentId: PI_ID,
      status,
      stripeRefundId,
      reservation: { id: 'res-1', status: reservationStatus },
    });

  beforeEach(async () => {
    jest.resetAllMocks();
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const moduleRef = await Test.createTestingModule({
      providers: [
        PaymentsService,
        { provide: PrismaService, useValue: prisma },
        { provide: StripeService, useValue: stripe },
        { provide: EventEmitter2, useValue: events },
      ],
    }).compile();
    service = moduleRef.get(PaymentsService);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('payment_intent.succeeded', () => {
    it('confirms the reservation and marks the payment SUCCEEDED in one transaction', async () => {
      paid(1, 1);

      await service.handleWebhookEvent(succeeded());

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.payment.updateManyAndReturn).toHaveBeenCalledWith({
        where: {
          stripePaymentIntentId: PI_ID,
          // FAILED too: a retry on the same intent can succeed after a failure
          status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
        },
        // review fix: amount follows what Stripe charged, not what we sent
        data: {
          status: PaymentStatus.SUCCEEDED,
          paidAt: expect.any(Date),
          amount: 50000,
        },
        select: { reservationId: true },
      });
      expect(prisma.reservation.updateMany).toHaveBeenCalledWith({
        where: {
          status: ReservationStatus.PENDING_PAYMENT,
          payment: { stripePaymentIntentId: PI_ID },
        },
        data: { status: ReservationStatus.CONFIRMED },
      });
      expectSignals(1);
      // Normal path: no lookup, no refund.
      expect(prisma.payment.findUnique).not.toHaveBeenCalled();
      expect(refunds.create).not.toHaveBeenCalled();
    });

    it('does nothing for an unknown intent', async () => {
      paid(0, 0);
      prisma.payment.findUnique.mockResolvedValue(null);

      await service.handleWebhookEvent(succeeded());

      expect(refunds.create).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(
        expect.stringContaining('No payment for'),
      );
    });

    // Replay of an already processed event: the player keeps the seat.
    it.each([
      ReservationStatus.CONFIRMED,
      ReservationStatus.SEATED,
      ReservationStatus.COMPLETED,
    ])(
      'never refunds a replayed event when the reservation is %s',
      async (status) => {
        paid(0, 0);
        storedPayment(status);

        await service.handleWebhookEvent(succeeded());

        expect(refunds.create).not.toHaveBeenCalled();
        expect(prisma.payment.updateMany).not.toHaveBeenCalled();
        expectSignals(0);
        expect(logSpy).toHaveBeenCalledWith(`Already handled ${PI_ID}`);
      },
    );

    it.each([
      ReservationStatus.EXPIRED,
      ReservationStatus.CANCELLED,
      ReservationStatus.NO_SHOW,
    ])(
      'refunds when the reservation is %s and stores the refund id',
      async (status) => {
        paid(1, 0);
        storedPayment(status);
        refunds.create.mockResolvedValue({ id: 're_1' });

        await service.handleWebhookEvent(succeeded());

        expect(prisma.payment.findUnique).toHaveBeenCalledWith({
          where: { stripePaymentIntentId: PI_ID },
          include: { reservation: true },
        });
        expect(refunds.create).toHaveBeenCalledWith(
          { payment_intent: PI_ID },
          { idempotencyKey: `refund-${PI_ID}` },
        );
        expect(prisma.payment.updateMany).toHaveBeenLastCalledWith({
          where: { id: 'pay-1', stripeRefundId: null },
          data: { stripeRefundId: 're_1' },
        });
        expect(warnSpy).toHaveBeenCalledWith(
          `Refunded ${PI_ID}: reservation ${status}`,
        );
        expectSignals(2); // paid, then refund sent
      },
    );

    // Refund failed the first time (500 -> Stripe retries): the payment is
    // already SUCCEEDED so the tx counts are 0, the refund must still happen.
    it('retries the refund on replay if the first attempt failed', async () => {
      paid(0, 0);
      storedPayment(ReservationStatus.EXPIRED);
      refunds.create.mockResolvedValue({ id: 're_1' });

      await service.handleWebhookEvent(succeeded());

      expect(refunds.create).toHaveBeenCalledTimes(1);
    });

    it('does not refund twice once the refund id is stored', async () => {
      paid(0, 0);
      storedPayment(ReservationStatus.EXPIRED, 're_1');

      await service.handleWebhookEvent(succeeded());

      expect(refunds.create).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(`Already refunded ${PI_ID}`);
    });

    it('propagates a Stripe refund error so Stripe retries the event', async () => {
      paid(1, 0);
      storedPayment(ReservationStatus.EXPIRED);
      refunds.create.mockRejectedValue(new Error('stripe down'));

      await expect(service.handleWebhookEvent(succeeded())).rejects.toThrow(
        'stripe down',
      );
      // Refund id not stored -> next replay will try again.
      expect(prisma.payment.updateMany).not.toHaveBeenCalled();
    });

    it('propagates a DB error so Stripe retries the event', async () => {
      prisma.$transaction.mockRejectedValue(new Error('db down'));

      await expect(service.handleWebhookEvent(succeeded())).rejects.toThrow(
        'db down',
      );
    });
  });

  // Called directly by ReservationsService.cancel and by the cron.
  describe('refundIfOrphan (direct call)', () => {
    it('finds the payment by reservationId and refunds a CANCELLED reservation', async () => {
      storedPayment(ReservationStatus.CANCELLED);
      refunds.create.mockResolvedValue({ id: 're_1' });

      await service.refundIfOrphan({ reservationId: 'res-1' });

      expect(prisma.payment.findUnique).toHaveBeenCalledWith({
        where: { reservationId: 'res-1' },
        include: { reservation: true },
      });
      // idempotency key always derived from the stored intent id
      expect(refunds.create).toHaveBeenCalledWith(
        { payment_intent: PI_ID },
        { idempotencyKey: `refund-${PI_ID}` },
      );
    });

    it.each([
      PaymentStatus.PENDING,
      PaymentStatus.FAILED,
      PaymentStatus.REFUNDED,
    ])('never refunds a %s payment (nothing to give back)', async (status) => {
      storedPayment(ReservationStatus.CANCELLED, null, status);

      await service.refundIfOrphan({ reservationId: 'res-1' });

      expect(refunds.create).not.toHaveBeenCalled();
      expect(prisma.payment.updateMany).not.toHaveBeenCalled();
    });

    it('does nothing when the reservation has no payment', async () => {
      prisma.payment.findUnique.mockResolvedValue(null);

      await service.refundIfOrphan({ reservationId: 'res-1' });

      expect(refunds.create).not.toHaveBeenCalled();
    });
  });

  describe('refundOrphans (cron sweep)', () => {
    it('looks for SUCCEEDED payments without refund on EXPIRED / CANCELLED / NO_SHOW reservations', async () => {
      prisma.payment.findMany.mockResolvedValue([]);

      await expect(service.refundOrphans()).resolves.toBe(0);

      expect(prisma.payment.findMany).toHaveBeenCalledWith({
        where: {
          status: PaymentStatus.SUCCEEDED,
          stripeRefundId: null,
          reservation: {
            status: {
              in: [
                ReservationStatus.EXPIRED,
                ReservationStatus.CANCELLED,
                ReservationStatus.NO_SHOW,
              ],
            },
          },
        },
        select: { id: true },
      });
      expect(refunds.create).not.toHaveBeenCalled();
    });

    it('refunds each orphan, and one failure does not stop the others', async () => {
      prisma.payment.findMany.mockResolvedValue([
        { id: 'pay-a' },
        { id: 'pay-b' },
      ]);
      storedPayment(ReservationStatus.EXPIRED);
      refunds.create
        .mockRejectedValueOnce(new Error('stripe down'))
        .mockResolvedValueOnce({ id: 're_b' });
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();

      await expect(service.refundOrphans()).resolves.toBe(2);

      expect(prisma.payment.findUnique).toHaveBeenNthCalledWith(1, {
        where: { id: 'pay-a' },
        include: { reservation: true },
      });
      expect(prisma.payment.findUnique).toHaveBeenNthCalledWith(2, {
        where: { id: 'pay-b' },
        include: { reservation: true },
      });
      expect(refunds.create).toHaveBeenCalledTimes(2);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('pay-a'),
        expect.any(Error),
      );
    });
  });

  describe('payment_intent.payment_failed', () => {
    // Événement Stripe d'un paiement refusé.
    const failed = () => event('payment_intent.payment_failed', { id: PI_ID });

    it('marks a PENDING payment FAILED, reservation untouched, no refund', async () => {
      prisma.payment.updateMany.mockResolvedValue({ count: 1 });

      await service.handleWebhookEvent(failed());

      expect(prisma.payment.updateMany).toHaveBeenCalledWith({
        where: { stripePaymentIntentId: PI_ID, status: PaymentStatus.PENDING },
        data: { status: PaymentStatus.FAILED },
      });
      // the player can retry until the reservation expires
      expect(prisma.reservation.updateMany).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(refunds.create).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(`payment_failed ${PI_ID}`);
    });

    // A late failure event must never overwrite a SUCCEEDED payment: the
    // PENDING filter makes updateMany match nothing.
    it('is a no-op after a success, a replay or for an unknown intent (count 0)', async () => {
      prisma.payment.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.handleWebhookEvent(failed()),
      ).resolves.toBeUndefined();

      expect(logSpy).toHaveBeenCalledWith(
        `Already handled or unknown intent ${PI_ID}`,
      );
    });

    it('failure then successful retry on the same intent: reservation CONFIRMED', async () => {
      prisma.payment.updateMany.mockResolvedValue({ count: 1 });
      await service.handleWebhookEvent(failed());

      paid(1, 1);
      await service.handleWebhookEvent(succeeded());

      // the success update accepts a FAILED payment
      expect(prisma.payment.updateManyAndReturn).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
          }),
        }),
      );
      expect(prisma.reservation.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: ReservationStatus.CONFIRMED },
        }),
      );
      expect(refunds.create).not.toHaveBeenCalled();
    });
  });

  // Called by ReservationsService.expirePendingPayments.
  describe('cancelIntents', () => {
    it('cancels the open intents of the expired reservations, then marks them FAILED', async () => {
      prisma.payment.findMany.mockResolvedValue([
        { id: 'pay-a', stripePaymentIntentId: 'pi_a' },
      ]);
      paymentIntents.cancel.mockResolvedValue({});
      prisma.payment.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.cancelIntents(['res-a', 'res-b'])).resolves.toBe(1);

      // only unpaid payments: a SUCCEEDED / REFUNDED one is never cancelled
      expect(prisma.payment.findMany).toHaveBeenCalledWith({
        where: {
          reservationId: { in: ['res-a', 'res-b'] },
          status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
        },
        select: { id: true, stripePaymentIntentId: true },
      });
      expect(paymentIntents.cancel).toHaveBeenCalledWith('pi_a');
      // conditional: a success that landed in between is never overwritten
      expect(prisma.payment.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'pay-a',
          status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
        },
        data: { status: PaymentStatus.FAILED },
      });
      expect(paymentIntents.cancel.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.payment.updateMany.mock.invocationCallOrder[0],
      );
    });

    it('a reservation without payment: no Stripe call', async () => {
      prisma.payment.findMany.mockResolvedValue([]);

      await expect(service.cancelIntents(['res-a'])).resolves.toBe(0);
      expect(paymentIntents.cancel).not.toHaveBeenCalled();
      expect(prisma.payment.updateMany).not.toHaveBeenCalled();
    });

    // Typical case: the intent succeeded just before the cancel. Stripe
    // refuses, the payment is left as is, the webhook will refund.
    it('a Stripe refusal is logged, leaves the payment untouched and does not stop the others', async () => {
      prisma.payment.findMany.mockResolvedValue([
        { id: 'pay-a', stripePaymentIntentId: 'pi_a' },
        { id: 'pay-b', stripePaymentIntentId: 'pi_b' },
      ]);
      paymentIntents.cancel
        .mockRejectedValueOnce(new Error('already succeeded'))
        .mockResolvedValueOnce({});
      prisma.payment.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.cancelIntents(['res-a', 'res-b'])).resolves.toBe(1);

      expect(paymentIntents.cancel).toHaveBeenCalledTimes(2);
      expect(prisma.payment.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.payment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'pay-b' }),
        }),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        'Could not cancel pi_a',
        expect.any(Error),
      );
    });
  });

  // Review fix 4: catch-up for intents left open by a failed cancel at expiry.
  describe('cancelExpiredIntents (cron catch-up)', () => {
    it('only PENDING payments of EXPIRED reservations (FAILED = already cancelled)', async () => {
      prisma.payment.findMany.mockResolvedValue([
        { id: 'pay-a', stripePaymentIntentId: 'pi_a' },
      ]);
      paymentIntents.cancel.mockResolvedValue({});
      prisma.payment.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.cancelExpiredIntents()).resolves.toBe(1);

      expect(prisma.payment.findMany).toHaveBeenCalledWith({
        where: {
          status: PaymentStatus.PENDING,
          reservation: { status: ReservationStatus.EXPIRED },
        },
        select: { id: true, stripePaymentIntentId: true },
      });
      expect(paymentIntents.cancel).toHaveBeenCalledWith('pi_a');
      expect(prisma.payment.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'pay-a',
          status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
        },
        data: { status: PaymentStatus.FAILED },
      });
    });

    it('nothing left open: no Stripe call', async () => {
      prisma.payment.findMany.mockResolvedValue([]);

      await expect(service.cancelExpiredIntents()).resolves.toBe(0);
      expect(paymentIntents.cancel).not.toHaveBeenCalled();
    });
  });

  describe('charge.refunded', () => {
    // Événement Stripe d'un remboursement total, modifiable via overrides.
    const refunded = (overrides: Record<string, unknown> = {}) =>
      event('charge.refunded', {
        id: 'ch_1',
        refunded: true,
        payment_intent: PI_ID,
        ...overrides,
      });
    // The Payment row as onChargeRefunded reads it.
    const stored = (stripeRefundId: string | null) =>
      prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-1',
        reservationId: 'res-1',
        stripeRefundId,
      });

    it('refund made by the app: REFUNDED, refund id kept, no Stripe call', async () => {
      stored('re_app');
      counts(1, 0);

      await service.handleWebhookEvent(refunded());

      expect(prisma.payment.findUnique).toHaveBeenCalledWith({
        where: { stripePaymentIntentId: PI_ID },
        select: { id: true, stripeRefundId: true, reservationId: true },
      });
      expect(refunds.list).not.toHaveBeenCalled();
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.payment.updateMany).toHaveBeenCalledWith({
        where: { id: 'pay-1', status: PaymentStatus.SUCCEEDED },
        data: {
          status: PaymentStatus.REFUNDED,
          refundedAt: expect.any(Date),
          stripeRefundId: 're_app',
        },
      });
      expectSignals(1);
    });

    // Review fix: refund from the Stripe dashboard on a CONFIRMED reservation.
    it('refund from the dashboard: stores the refund id and cancels the CONFIRMED reservation', async () => {
      stored(null);
      refunds.list.mockResolvedValue({ data: [{ id: 're_dash' }] });
      counts(1, 1);

      await service.handleWebhookEvent(refunded());

      expect(refunds.list).toHaveBeenCalledWith({
        payment_intent: PI_ID,
        limit: 1,
      });
      expect(prisma.payment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ stripeRefundId: 're_dash' }),
        }),
      );
      // only a CONFIRMED one: SEATED / COMPLETED got their chips, untouched
      expect(prisma.reservation.updateMany).toHaveBeenCalledWith({
        where: {
          status: ReservationStatus.CONFIRMED,
          payment: { id: 'pay-1' },
        },
        data: {
          status: ReservationStatus.CANCELLED,
          cancelledAt: expect.any(Date),
        },
      });
      expect(warnSpy).toHaveBeenCalledWith(
        `Refunded outside the app: cancelled ${PI_ID}`,
      );
    });

    it('takes the refund id from the event when Stripe includes it', async () => {
      stored(null);
      counts(1, 0);

      await service.handleWebhookEvent(
        refunded({ refunds: { data: [{ id: 're_event' }] } }),
      );

      expect(refunds.list).not.toHaveBeenCalled();
      expect(prisma.payment.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ stripeRefundId: 're_event' }),
        }),
      );
    });

    it('propagates a Stripe error so Stripe retries the event', async () => {
      stored(null);
      refunds.list.mockRejectedValue(new Error('stripe down'));

      await expect(service.handleWebhookEvent(refunded())).rejects.toThrow(
        'stripe down',
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('accepts an expanded payment_intent object', async () => {
      stored('re_app');
      counts(1, 0);

      await service.handleWebhookEvent(
        refunded({ payment_intent: { id: PI_ID } }),
      );

      expect(prisma.payment.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { stripePaymentIntentId: PI_ID } }),
      );
    });

    it('is a no-op on replay (counts 0)', async () => {
      stored('re_app');
      counts(0, 0);

      await expect(
        service.handleWebhookEvent(refunded()),
      ).resolves.toBeUndefined();
      expect(logSpy).toHaveBeenCalledWith(`Already handled ${PI_ID}`);
      expectSignals(0);
    });

    it('does nothing for an unknown intent', async () => {
      prisma.payment.findUnique.mockResolvedValue(null);

      await service.handleWebhookEvent(refunded());

      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith(`Unknown intent ${PI_ID}`);
    });

    it.each([
      ['a partial refund', { refunded: false }],
      ['a charge without payment_intent', { payment_intent: null }],
    ])('ignores %s', async (_label, overrides) => {
      await service.handleWebhookEvent(refunded(overrides));

      expect(prisma.payment.findUnique).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('other events', () => {
    it('warns on an event type it does not handle', async () => {
      await service.handleWebhookEvent(
        event('customer.created', { id: 'cus_1' }),
      );

      expect(warnSpy).toHaveBeenCalledWith(
        'Ignored Stripe event customer.created',
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.payment.updateMany).not.toHaveBeenCalled();
    });
  });
});

// History routes: Prisma queries (shape, filters) and totals of the listed items.
describe('PaymentsService history', () => {
  const CASINO_ID = 'casino-1';
  const prisma = {
    payment: { findMany: jest.fn() },
  };
  let service: PaymentsService;

  beforeEach(async () => {
    jest.resetAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        PaymentsService,
        { provide: PrismaService, useValue: prisma },
        { provide: StripeService, useValue: {} },
        { provide: EventEmitter2, useValue: events },
      ],
    }).compile();
    service = moduleRef.get(PaymentsService);
  });

  describe('findMine', () => {
    it('lists the player’s payments, newest first, with reservation / table / casino', async () => {
      prisma.payment.findMany.mockResolvedValue([{ id: 'pay-1' }]);

      await expect(service.findMine('user-1')).resolves.toEqual([
        { id: 'pay-1' },
      ]);

      const args = prisma.payment.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ reservation: { userId: 'user-1' } });
      expect(args.orderBy).toEqual({ createdAt: 'desc' });
      // the shape myPaymentSchema expects
      expect(
        args.include.reservation.select.seat.select.table.select.casino,
      ).toEqual({ select: { id: true, name: true } });
    });
  });

  describe('findForCasino', () => {
    // Fabrique une ligne de paiement réduite aux champs utiles pour les totaux.
    const payment = (
      status: PaymentStatus,
      amount: number,
      stripeRefundId: string | null = null,
    ) => ({ status, amount, stripeRefundId });

    beforeEach(() => {
      prisma.payment.findMany.mockResolvedValue([]);
    });

    // Récupère le filtre `where` passé à Prisma au premier appel.
    const whereOf = () => prisma.payment.findMany.mock.calls[0][0].where;

    it('scopes to the casino; no filter -> no status / date constraint', async () => {
      await service.findForCasino(CASINO_ID, {});

      expect(whereOf()).toEqual({
        reservation: { seat: { table: { casinoId: CASINO_ID } } },
        status: undefined,
        createdAt: { gte: undefined, lt: undefined },
      });
    });

    it('filters on the status; totals cover the listed items only', async () => {
      prisma.payment.findMany.mockResolvedValue([
        payment(PaymentStatus.REFUNDED, 50000, 're_1'),
      ]);

      const result = await service.findForCasino(CASINO_ID, {
        status: PaymentStatus.REFUNDED,
        from: '2026-12-01',
      });

      expect(whereOf().status).toBe(PaymentStatus.REFUNDED);
      expect(prisma.payment.findMany).toHaveBeenCalledTimes(1);
      expect(result.totals).toEqual({ collected: 50000, refunded: 50000 });
    });

    // Review fix: casino days (05:00 Paris = 04:00Z in winter), like the floor.
    it('`to` is inclusive: the bound is the start of the next casino day (exclusive)', async () => {
      await service.findForCasino(CASINO_ID, {
        from: '2026-12-01',
        to: '2026-12-04',
      });

      expect(whereOf().createdAt).toEqual({
        gte: new Date('2026-12-01T04:00:00Z'),
        lt: new Date('2026-12-05T04:00:00Z'),
      });
    });

    it('accepts a single day (from = to)', async () => {
      await service.findForCasino(CASINO_ID, {
        from: '2026-12-04',
        to: '2026-12-04',
      });

      expect(whereOf().createdAt).toEqual({
        gte: new Date('2026-12-04T04:00:00Z'),
        lt: new Date('2026-12-05T04:00:00Z'),
      });
    });

    it('400 when from is after to, without querying', async () => {
      await expect(
        service.findForCasino(CASINO_ID, {
          from: '2026-12-05',
          to: '2026-12-04',
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.payment.findMany).not.toHaveBeenCalled();
    });

    it('collected = SUCCEEDED + REFUNDED, refunded = REFUNDED; PENDING / FAILED ignored', async () => {
      prisma.payment.findMany.mockResolvedValue([
        payment(PaymentStatus.SUCCEEDED, 100000),
        payment(PaymentStatus.SUCCEEDED, 50000),
        payment(PaymentStatus.REFUNDED, 50000, 're_1'),
        payment(PaymentStatus.PENDING, 70000),
        payment(PaymentStatus.FAILED, 90000),
      ]);

      const result = await service.findForCasino(CASINO_ID, {});

      expect(result.totals).toEqual({ collected: 200000, refunded: 50000 });
    });

    it('no payment -> totals at 0', async () => {
      const result = await service.findForCasino(CASINO_ID, {});

      expect(result).toEqual({
        items: [],
        totals: { collected: 0, refunded: 0 },
      });
    });

    // Review fix: a refund sent to Stripe counts as refunded right away.
    it('refunded also counts SUCCEEDED payments whose refund is on its way', async () => {
      prisma.payment.findMany.mockResolvedValue([
        payment(PaymentStatus.SUCCEEDED, 120000),
        payment(PaymentStatus.SUCCEEDED, 30000, 're_pending'),
        payment(PaymentStatus.REFUNDED, 50000, 're_done'),
      ]);

      const result = await service.findForCasino(CASINO_ID, {});

      // collected unchanged: the money was charged
      expect(result.totals).toEqual({ collected: 200000, refunded: 80000 });
    });

    it('returns the items as listed by Prisma', async () => {
      prisma.payment.findMany.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);

      const result = await service.findForCasino(CASINO_ID, {});

      expect(result.items).toEqual([{ id: 'a' }, { id: 'b' }]);
      expect(prisma.payment.findMany.mock.calls[0][0].orderBy).toEqual({
        createdAt: 'desc',
      });
    });
  });
});
