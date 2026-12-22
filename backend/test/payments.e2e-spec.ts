import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  jest,
} from '@jest/globals';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { StripeService } from '../src/payments/stripe.service';
import {
  PaymentStatus,
  PokerVariant,
  ReservationStatus,
  Role,
} from '../src/generated/prisma/enums';

// POST /api/reservations/:id/payment through HTTP: auth guard, role guard,
// DTO and param validation, response serialization (createPaymentResponseSchema).
// Stripe is replaced by a fake: CI runs with Vault's placeholder key
// (sk_test_run_make_vault_secrets) and no network.
describe('POST /api/reservations/:id/payment (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let casinoId: string;
  const seatIds: string[] = [];
  let nextSeat = 1;

  const prefix = `pay${Date.now().toString(36)}`;
  const PASSWORD = 'Correct-Horse-9-Battery!';
  // Table bigBlind = 2 -> buy-in 10000..30000 centimes, step 1000
  const SEATS = 10;

  // tomorrow 18:00 UTC: in the future, within 7 days, outside 5h-8h Paris
  const arrivalAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  arrivalAt.setUTCHours(18, 0, 0, 0);

  // Fake Stripe: each create returns a new PaymentIntent id,
  // update echoes the id and the new amount.
  let piCounter = 0;
  const paymentIntents = {
    create: jest.fn(async (params: { amount: number }, _options?: unknown) => {
      piCounter += 1;
      const id = `pi_${prefix}_${piCounter}`;
      return {
        id,
        client_secret: `${id}_secret_x`,
        amount: params.amount,
        currency: 'chf',
      };
    }),
    update: jest.fn(async (id: string, params: { amount: number }) => ({
      id,
      client_secret: `${id}_secret_x`,
      amount: params.amount,
      currency: 'chf',
    })),
  };
  const fakeStripe = {
    client: { paymentIntents },
    webhookSecret: 'whsec_test',
  };

  // Serveur HTTP de l'application de test.
  const server = () => app.getHttpServer();
  // Email unique à ce fichier de test.
  const email = (name: string) => `${prefix}-${name}@test.local`;
  // URL du paiement d'une réservation.
  const url = (id: string) => `/api/reservations/${id}/payment`;

  // pseudo is capped at 20 chars (PSEUDO_MAX_LEN): a counter, not the name
  let userCounter = 0;
  // Inscrit un joueur par l'API et renvoie son id.
  const register = async (name: string) => {
    userCounter += 1;
    const res = await request(server())
      .post('/api/auth/register')
      .send({
        pseudo: `${prefix}-${userCounter}`,
        email: email(name),
        firstName: 'Test',
        lastName: name,
        birthDate: '1990-01-01',
        password: PASSWORD,
      })
      .expect(201);
    return res.body.id as string;
  };

  // Connecte un joueur et renvoie un agent qui garde son cookie.
  const loggedInAgent = async (name: string) => {
    const agent = request.agent(server());
    await agent
      .post('/api/auth/login')
      .send({ email: email(name), password: PASSWORD })
      .expect(200);
    return agent;
  };

  // A new player with one PENDING_PAYMENT reservation on a free seat.
  // One player per scenario: a player can only hold one active reservation.
  const playerWithReservation = async (name: string) => {
    const userId = await register(name);
    const reservation = await prisma.reservation.create({
      data: {
        userId,
        seatId: seatIds[nextSeat++],
        arrivalAt,
        status: ReservationStatus.PENDING_PAYMENT,
      },
    });
    const agent = await loggedInAgent(name);
    return { userId, reservationId: reservation.id, agent };
  };

  // Relit les paiements d'une réservation en base.
  const paymentsOf = (reservationId: string) =>
    prisma.payment.findMany({ where: { reservationId } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(StripeService)
      .useValue(fakeStripe)
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    const casino = await prisma.casino.create({
      data: {
        name: `${prefix}-casino`,
        city: 'Test',
        address: `${prefix}-address`,
      },
    });
    casinoId = casino.id;
    const table = await prisma.pokerTable.create({
      data: {
        casinoId,
        name: `${prefix}-table`,
        variant: PokerVariant.TEXAS_HOLDEM,
        smallBlind: 1,
        bigBlind: 2,
        maxSeats: SEATS,
        seats: {
          createMany: {
            data: Array.from({ length: SEATS }, (_, i) => ({
              seatNumber: i + 1,
            })),
          },
        },
      },
      include: { seats: true },
    });
    for (const seat of table.seats) seatIds[seat.seatNumber] = seat.id;
  });

  beforeEach(() => {
    paymentIntents.create.mockClear();
    paymentIntents.update.mockClear();
  });

  // Other e2e suites wipe ALL users: no payment or reservation may survive
  // (onDelete: Restrict). Payments first, they reference reservations.
  afterAll(async () => {
    await prisma.payment.deleteMany({
      where: { reservation: { seat: { table: { casinoId } } } },
    });
    await prisma.reservation.deleteMany({
      where: { seat: { table: { casinoId } } },
    });
    await prisma.seat.deleteMany({ where: { table: { casinoId } } });
    await prisma.pokerTable.deleteMany({ where: { casinoId } });
    await prisma.casino.delete({ where: { id: casinoId } });
    await prisma.user.deleteMany({
      where: { email: { startsWith: `${prefix}-` } },
    });
    await app.close();
  });

  describe('access', () => {
    let reservationId: string;

    beforeAll(async () => {
      ({ reservationId } = await playerWithReservation('access-owner'));
    });

    it('401 without cookie, and Stripe is never called', async () => {
      await request(server())
        .post(url(reservationId))
        .send({ amount: 10000 })
        .expect(401);
      expect(paymentIntents.create).not.toHaveBeenCalled();
      await expect(paymentsOf(reservationId)).resolves.toHaveLength(0);
    });

    it('403 for an admin account (@Roles(Role.USER))', async () => {
      const adminId = await register('admin');
      await prisma.user.update({
        where: { id: adminId },
        data: { role: Role.ADMIN },
      });
      const admin = await loggedInAgent('admin');

      await admin.post(url(reservationId)).send({ amount: 10000 }).expect(403);
      expect(paymentIntents.create).not.toHaveBeenCalled();
    });

    it("404 for another player's reservation (its existence is not revealed)", async () => {
      await register('intruder');
      const intruder = await loggedInAgent('intruder');

      const res = await intruder
        .post(url(reservationId))
        .send({ amount: 10000 })
        .expect(404);
      expect(res.body.message).toBe('Reservation not found');
      expect(paymentIntents.create).not.toHaveBeenCalled();
      await expect(paymentsOf(reservationId)).resolves.toHaveLength(0);
    });
  });

  describe('validation -> 400, nothing reaches Stripe', () => {
    let agent: Awaited<ReturnType<typeof loggedInAgent>>;
    let reservationId: string;

    beforeAll(async () => {
      ({ agent, reservationId } = await playerWithReservation('validation'));
    });

    it('400 when the id is not a UUID (ParseUUIDPipe)', async () => {
      await agent.post(url('not-a-uuid')).send({ amount: 10000 }).expect(400);
    });

    it.each([
      ['missing', {}],
      ['a string', { amount: '10000' }],
      ['not an integer', { amount: 10000.5 }],
      ['zero', { amount: 0 }],
      ['negative', { amount: -10000 }],
    ])('400 when amount is %s (DTO)', async (_label, body) => {
      await agent.post(url(reservationId)).send(body).expect(400);
    });

    it.each([
      [5000, 'under the minimum'],
      [31000, 'over the maximum'],
      [10500, 'off the step'],
    ])('400 for %i (%s, buy-in rule)', async (amount) => {
      const res = await agent
        .post(url(reservationId))
        .send({ amount })
        .expect(400);
      expect(res.body.message).toBe('Invalid buy-in amount for this table');
    });

    it('none of the above called Stripe or created a payment', async () => {
      expect(paymentIntents.create).not.toHaveBeenCalled();
      await expect(paymentsOf(reservationId)).resolves.toHaveLength(0);
    });

    it('404 for an unknown reservation', async () => {
      await agent
        .post(url('00000000-0000-4000-8000-000000000000'))
        .send({ amount: 10000 })
        .expect(404);
    });
  });

  describe('create then update', () => {
    let agent: Awaited<ReturnType<typeof loggedInAgent>>;
    let reservationId: string;
    let firstPi: string;

    beforeAll(async () => {
      ({ agent, reservationId } = await playerWithReservation('happy'));
    });

    it('201 creates the PaymentIntent, with exactly the response keys', async () => {
      const res = await agent
        .post(url(reservationId))
        .send({ amount: 10000 })
        .expect(201);

      expect(Object.keys(res.body).sort()).toEqual([
        'amount',
        'clientSecret',
        'currency',
        'expiresAt',
      ]);
      expect(res.body).toMatchObject({ amount: 10000, currency: 'chf' });
      expect(res.body.clientSecret).toMatch(/_secret_/);
      // ISO string, 15 min after the reservation was created
      expect(typeof res.body.expiresAt).toBe('string');
      const reservation = await prisma.reservation.findUniqueOrThrow({
        where: { id: reservationId },
      });
      expect(new Date(res.body.expiresAt).getTime()).toBe(
        reservation.createdAt.getTime() + 15 * 60 * 1000,
      );

      expect(paymentIntents.create).toHaveBeenCalledTimes(1);
      expect(paymentIntents.create).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 10000,
          currency: 'chf',
          metadata: { reservationId },
        }),
        { idempotencyKey: `pi-${reservationId}` },
      );

      const payments = await paymentsOf(reservationId);
      expect(payments).toHaveLength(1);
      expect(payments[0]).toMatchObject({
        amount: 10000,
        status: PaymentStatus.PENDING,
      });
      firstPi = payments[0].stripePaymentIntentId;
    });

    it('201 on a second call updates the same PaymentIntent, still one payment row', async () => {
      const res = await agent
        .post(url(reservationId))
        .send({ amount: 20000 })
        .expect(201);

      expect(res.body.amount).toBe(20000);
      expect(paymentIntents.create).not.toHaveBeenCalled();
      expect(paymentIntents.update).toHaveBeenCalledWith(firstPi, {
        amount: 20000,
      });

      const payments = await paymentsOf(reservationId);
      expect(payments).toHaveLength(1);
      expect(payments[0]).toMatchObject({
        amount: 20000,
        status: PaymentStatus.PENDING,
        stripePaymentIntentId: firstPi,
      });
    });

    it('201 after a FAILED payment: retried on the same PaymentIntent, back to PENDING', async () => {
      await prisma.payment.updateMany({
        where: { reservationId },
        data: { status: PaymentStatus.FAILED },
      });

      await agent.post(url(reservationId)).send({ amount: 30000 }).expect(201);

      expect(paymentIntents.update).toHaveBeenCalledWith(firstPi, {
        amount: 30000,
      });
      const payments = await paymentsOf(reservationId);
      expect(payments).toHaveLength(1);
      expect(payments[0]).toMatchObject({
        amount: 30000,
        status: PaymentStatus.PENDING,
      });
    });

    it('409 once the payment has succeeded, and the payment is unchanged', async () => {
      await prisma.payment.updateMany({
        where: { reservationId },
        data: { status: PaymentStatus.SUCCEEDED },
      });

      const res = await agent
        .post(url(reservationId))
        .send({ amount: 10000 })
        .expect(409);
      expect(res.body.message).toBe('This reservation is already paid');
      expect(paymentIntents.update).not.toHaveBeenCalled();
      await expect(paymentsOf(reservationId)).resolves.toMatchObject([
        { amount: 30000, status: PaymentStatus.SUCCEEDED },
      ]);
    });
  });

  describe('reservation not payable -> 409', () => {
    it.each([
      ReservationStatus.CONFIRMED,
      ReservationStatus.CANCELLED,
      ReservationStatus.EXPIRED,
    ])('409 when the reservation is %s', async (status) => {
      const { agent, reservationId } = await playerWithReservation(
        `status-${status.toLowerCase()}`,
      );
      await prisma.reservation.update({
        where: { id: reservationId },
        data: {
          status,
          ...(status === ReservationStatus.CANCELLED && {
            cancelledAt: new Date(),
          }),
        },
      });

      const res = await agent
        .post(url(reservationId))
        .send({ amount: 10000 })
        .expect(409);
      expect(res.body.message).toBe('The reservation is not awaiting payment');
      expect(paymentIntents.create).not.toHaveBeenCalled();
      await expect(paymentsOf(reservationId)).resolves.toHaveLength(0);
    });

    it('409 when the 15 min payment window is over (cron not run yet)', async () => {
      const { agent, reservationId } =
        await playerWithReservation('window-over');
      await prisma.reservation.update({
        where: { id: reservationId },
        data: { createdAt: new Date(Date.now() - 16 * 60 * 1000) },
      });

      const res = await agent
        .post(url(reservationId))
        .send({ amount: 10000 })
        .expect(409);
      expect(res.body.message).toBe('The payment window has expired');
      expect(paymentIntents.create).not.toHaveBeenCalled();
    });
  });
});
