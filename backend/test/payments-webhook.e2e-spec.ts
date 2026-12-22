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
import Stripe from 'stripe';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { StripeService } from '../src/payments/stripe.service';
import {
  CasinoRole,
  PaymentStatus,
  PokerVariant,
  ReservationStatus,
  Role,
} from '../src/generated/prisma/enums';

// Stripe webhook + payment history through HTTP.
// Signatures are real: the Stripe library signs and verifies offline (HMAC),
// so the controller's constructEvent runs for real. Only the outgoing calls
// (create intent, refund) are faked: CI has no network and no real key.
describe('Stripe webhook and payment history (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let casinoId: string;
  let otherCasinoId: string;
  const seatIds: string[] = [];
  let nextSeat = 1;

  const prefix = `pwh${Date.now().toString(36)}`;
  const PASSWORD = 'Correct-Horse-9-Battery!';
  const WEBHOOK_SECRET = 'whsec_e2e_test_secret';
  const AMOUNT = 10000; // table bigBlind = 2 -> buy-in 10000..30000
  const SEATS = 10;

  const arrivalAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  arrivalAt.setUTCHours(18, 0, 0, 0);

  // Offline Stripe instance: webhooks.* never touches the network.
  const stripeLib = new Stripe('sk_test_offline');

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
    update: jest.fn(),
    cancel: jest.fn(async () => ({})),
  };
  let refundCounter = 0;
  const refunds = {
    create: jest.fn(async (_params: unknown, _options?: unknown) => {
      refundCounter += 1;
      return { id: `re_${prefix}_${refundCounter}` };
    }),
    // refund made from the Stripe dashboard: only Stripe knows its id
    list: jest.fn(async () => ({ data: [{ id: `re_${prefix}_dashboard` }] })),
  };
  const fakeStripe = {
    client: { paymentIntents, refunds, webhooks: stripeLib.webhooks },
    webhookSecret: WEBHOOK_SECRET,
  };

  // Serveur HTTP de l'application de test.
  const server = () => app.getHttpServer();
  // Email unique à ce fichier de test.
  const email = (name: string) => `${prefix}-${name}@test.local`;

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

  // New player, PENDING_PAYMENT reservation, PaymentIntent created through
  // the real route. One player per scenario (one active reservation each).
  const playerWithIntent = async (name: string) => {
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
    await agent
      .post(`/api/reservations/${reservation.id}/payment`)
      .send({ amount: AMOUNT })
      .expect(201);
    const payment = await prisma.payment.findUniqueOrThrow({
      where: { reservationId: reservation.id },
    });
    return {
      reservationId: reservation.id,
      intentId: payment.stripePaymentIntentId,
      agent,
    };
  };

  let eventCounter = 0;
  // Fabrique le JSON d'un événement Stripe, avec un id unique.
  const event = (type: string, object: Record<string, unknown>) => {
    eventCounter += 1;
    return JSON.stringify({
      id: `evt_${prefix}_${eventCounter}`,
      object: 'event',
      type,
      data: { object },
    });
  };
  // Événement Stripe d'un paiement réussi.
  const succeeded = (intentId: string) =>
    event('payment_intent.succeeded', {
      id: intentId,
      object: 'payment_intent',
      amount_received: AMOUNT,
    });
  // Événement Stripe d'un paiement refusé.
  const failed = (intentId: string) =>
    event('payment_intent.payment_failed', {
      id: intentId,
      object: 'payment_intent',
    });
  // Événement Stripe d'un remboursement total.
  const chargeRefunded = (intentId: string) =>
    event('charge.refunded', {
      id: `ch_${intentId}`,
      object: 'charge',
      refunded: true,
      payment_intent: intentId,
    });

  // Signe un événement comme le ferait Stripe.
  const sign = (payload: string, secret = WEBHOOK_SECRET) =>
    stripeLib.webhooks.generateTestHeaderString({ payload, secret });

  // Sends the exact signed bytes: the signature covers the raw body.
  const postWebhook = (
    payload: string,
    signature: string | null = sign(payload),
  ) => {
    const req = request(server())
      .post('/api/payments/webhook')
      .set('content-type', 'application/json');
    if (signature !== null) req.set('stripe-signature', signature);
    return req.send(payload);
  };

  // Relit le statut de la réservation et son paiement en base.
  const stateOf = async (reservationId: string) => {
    const r = await prisma.reservation.findUniqueOrThrow({
      where: { id: reservationId },
      include: { payment: true },
    });
    return { reservation: r.status, payment: r.payment };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(StripeService)
      .useValue(fakeStripe)
      .compile();
    // Same as main.ts: the webhook needs the raw body to check the signature
    app = moduleRef.createNestApplication({ rawBody: true });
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
    const other = await prisma.casino.create({
      data: {
        name: `${prefix}-other`,
        city: 'Test',
        address: `${prefix}-other-address`,
      },
    });
    otherCasinoId = other.id;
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
    paymentIntents.cancel.mockClear();
    refunds.create.mockClear();
  });

  // Other e2e suites wipe ALL users: no payment, reservation or membership
  // may survive (onDelete: Restrict). Payments first, they reference reservations.
  afterAll(async () => {
    await prisma.payment.deleteMany({
      where: { reservation: { seat: { table: { casinoId } } } },
    });
    await prisma.reservation.deleteMany({
      where: { seat: { table: { casinoId } } },
    });
    await prisma.membership.deleteMany({
      where: { casinoId: { in: [casinoId, otherCasinoId] } },
    });
    await prisma.seat.deleteMany({ where: { table: { casinoId } } });
    await prisma.pokerTable.deleteMany({ where: { casinoId } });
    await prisma.casino.deleteMany({
      where: { id: { in: [casinoId, otherCasinoId] } },
    });
    await prisma.user.deleteMany({
      where: { email: { startsWith: `${prefix}-` } },
    });
    await app.close();
  });

  describe('signature', () => {
    it('400 without a Stripe-Signature header', async () => {
      const res = await postWebhook(succeeded('pi_x'), null).expect(400);
      expect(res.body.message).toBe('Missing Stripe signature');
    });

    it('400 when signed with another secret', async () => {
      const payload = succeeded('pi_x');
      const res = await postWebhook(
        payload,
        sign(payload, 'whsec_not_ours'),
      ).expect(400);
      expect(res.body.message).toBe('Invalid Stripe signature');
    });

    it('400 when the body was altered after signing', async () => {
      const { reservationId, intentId } = await playerWithIntent('tamper');
      const original = failed(intentId);
      const tampered = succeeded(intentId);

      await postWebhook(tampered, sign(original)).expect(400);

      // nothing applied: still waiting for payment
      const state = await stateOf(reservationId);
      expect(state.reservation).toBe(ReservationStatus.PENDING_PAYMENT);
      expect(state.payment?.status).toBe(PaymentStatus.PENDING);
    });

    it('is public: no session cookie needed, 200 on a valid signature', async () => {
      await postWebhook(event('customer.created', { id: 'cus_1' })).expect(200);
    });
  });

  describe('payment_intent.succeeded', () => {
    it('confirms the reservation and marks the payment SUCCEEDED', async () => {
      const { reservationId, intentId } = await playerWithIntent('paid');

      await postWebhook(succeeded(intentId)).expect(200);

      const state = await stateOf(reservationId);
      expect(state.reservation).toBe(ReservationStatus.CONFIRMED);
      expect(state.payment?.status).toBe(PaymentStatus.SUCCEEDED);
      expect(state.payment?.paidAt).toBeInstanceOf(Date);
      expect(refunds.create).not.toHaveBeenCalled();
    });

    it('a replayed event changes nothing', async () => {
      const { reservationId, intentId } = await playerWithIntent('replay');
      const payload = succeeded(intentId);

      await postWebhook(payload).expect(200);
      const first = await stateOf(reservationId);
      await postWebhook(payload).expect(200);
      const second = await stateOf(reservationId);

      expect(second).toEqual(first);
      expect(refunds.create).not.toHaveBeenCalled();
    });

    it('failure then success on the same intent: CONFIRMED', async () => {
      const { reservationId, intentId } = await playerWithIntent('retry');

      await postWebhook(failed(intentId)).expect(200);
      expect(await stateOf(reservationId)).toMatchObject({
        reservation: ReservationStatus.PENDING_PAYMENT,
        payment: { status: PaymentStatus.FAILED },
      });

      await postWebhook(succeeded(intentId)).expect(200);
      expect(await stateOf(reservationId)).toMatchObject({
        reservation: ReservationStatus.CONFIRMED,
        payment: { status: PaymentStatus.SUCCEEDED },
      });
    });

    it('paid after expiry: refunded, reservation stays EXPIRED', async () => {
      const { reservationId, intentId } = await playerWithIntent('late');
      await prisma.reservation.update({
        where: { id: reservationId },
        data: { status: ReservationStatus.EXPIRED },
      });

      await postWebhook(succeeded(intentId)).expect(200);

      expect(refunds.create).toHaveBeenCalledWith(
        { payment_intent: intentId },
        { idempotencyKey: `refund-${intentId}` },
      );
      const state = await stateOf(reservationId);
      expect(state.reservation).toBe(ReservationStatus.EXPIRED);
      expect(state.payment?.status).toBe(PaymentStatus.SUCCEEDED);
      expect(state.payment?.stripeRefundId).toMatch(/^re_/);

      // replay: never a second refund
      await postWebhook(succeeded(intentId)).expect(200);
      expect(refunds.create).toHaveBeenCalledTimes(1);
    });

    it('unknown intent: 200, nothing written', async () => {
      await postWebhook(succeeded(`pi_${prefix}_unknown`)).expect(200);
      expect(refunds.create).not.toHaveBeenCalled();
    });
  });

  describe('full cycle', () => {
    it('reserve -> pay -> CONFIRMED -> cancel -> refund -> REFUNDED', async () => {
      const { reservationId, intentId, agent } =
        await playerWithIntent('cycle');

      await postWebhook(succeeded(intentId)).expect(200);
      expect((await stateOf(reservationId)).reservation).toBe(
        ReservationStatus.CONFIRMED,
      );

      const cancel = await agent
        .delete(`/api/reservations/${reservationId}`)
        .expect(200);
      expect(cancel.body.status).toBe(ReservationStatus.CANCELLED);
      expect(refunds.create).toHaveBeenCalledWith(
        { payment_intent: intentId },
        { idempotencyKey: `refund-${intentId}` },
      );

      // Stripe confirms the refund
      await postWebhook(chargeRefunded(intentId)).expect(200);

      const state = await stateOf(reservationId);
      expect(state.reservation).toBe(ReservationStatus.CANCELLED);
      expect(state.payment?.status).toBe(PaymentStatus.REFUNDED);
      expect(state.payment?.refundedAt).toBeInstanceOf(Date);
      expect(state.payment?.stripeRefundId).toMatch(/^re_/);

      // replayed charge.refunded: still REFUNDED, refundedAt unchanged
      await postWebhook(chargeRefunded(intentId)).expect(200);
      const again = await stateOf(reservationId);
      expect(again.payment?.refundedAt).toEqual(state.payment?.refundedAt);
    });
  });

  // Review fix: refund made by the staff from the Stripe dashboard.
  describe('charge.refunded without the app', () => {
    it('CONFIRMED -> refunded in the dashboard -> reservation CANCELLED, refund id stored', async () => {
      const { reservationId, intentId } = await playerWithIntent('dashboard');
      await postWebhook(succeeded(intentId)).expect(200);

      await postWebhook(chargeRefunded(intentId)).expect(200);

      const state = await stateOf(reservationId);
      expect(state.reservation).toBe(ReservationStatus.CANCELLED);
      expect(state.payment?.status).toBe(PaymentStatus.REFUNDED);
      expect(state.payment?.stripeRefundId).toBe(`re_${prefix}_dashboard`);
      expect(refunds.create).not.toHaveBeenCalled();
    });
  });

  describe('history', () => {
    // Runs after the scenarios above: the casino has payments in every state.
    let staff: Awaited<ReturnType<typeof loggedInAgent>>;
    let otherStaff: Awaited<ReturnType<typeof loggedInAgent>>;

    beforeAll(async () => {
      const staffId = await register('floor');
      const otherId = await register('otherfloor');
      await prisma.membership.createMany({
        data: [
          { userId: staffId, casinoId, role: CasinoRole.FLOOR },
          { userId: otherId, casinoId: otherCasinoId, role: CasinoRole.OWNER },
        ],
      });
      staff = await loggedInAgent('floor');
      otherStaff = await loggedInAgent('otherfloor');
    });

    it('GET /payments/me: only the caller’s payments, with table and casino', async () => {
      const { intentId, agent } = await playerWithIntent('mine');

      const res = await agent.get('/api/payments/me').expect(200);

      expect(res.body).toHaveLength(1);
      expect(res.body[0]).toMatchObject({
        amount: AMOUNT,
        status: PaymentStatus.PENDING,
        reservation: {
          seat: {
            table: {
              name: `${prefix}-table`,
              casino: { id: casinoId, name: `${prefix}-casino` },
            },
          },
        },
      });
      // never leaks Stripe ids
      expect(JSON.stringify(res.body)).not.toContain(intentId);
    });

    it('GET /payments/me: 401 without a session', async () => {
      await request(server()).get('/api/payments/me').expect(401);
    });

    it('GET /payments/me: 403 for an admin account (@Roles(Role.USER))', async () => {
      const adminId = await register('admin');
      await prisma.user.update({
        where: { id: adminId },
        data: { role: Role.ADMIN },
      });
      const admin = await loggedInAgent('admin');

      await admin.get('/api/payments/me').expect(403);
    });

    it('GET /casinos/:id/payments: staff sees all payments with consistent totals', async () => {
      const res = await staff
        .get(`/api/casinos/${casinoId}/payments`)
        .expect(200);

      const items: Array<{ id: string; amount: number; status: string }> =
        res.body.items;
      expect(items.length).toBeGreaterThan(0);
      // stripeRefundId is not exposed by the route: read it from the DB
      const rows = await prisma.payment.findMany({
        where: { id: { in: items.map((p) => p.id) } },
      });
      // Additionne les montants des paiements retenus par le filtre.
      const sum = (keep: (p: (typeof rows)[number]) => boolean) =>
        rows.filter(keep).reduce((total, p) => total + p.amount, 0);
      expect(res.body.totals).toEqual({
        collected: sum(
          (p) =>
            p.status === PaymentStatus.SUCCEEDED ||
            p.status === PaymentStatus.REFUNDED,
        ),
        // REFUNDED, plus refunds sent but not yet confirmed by charge.refunded
        refunded: sum(
          (p) =>
            p.status === PaymentStatus.REFUNDED ||
            (p.status === PaymentStatus.SUCCEEDED && p.stripeRefundId !== null),
        ),
      });
      expect(res.body.totals.refunded).toBeGreaterThan(0);
    });

    it('status filter applies to items and totals', async () => {
      const res = await staff
        .get(`/api/casinos/${casinoId}/payments?status=REFUNDED`)
        .expect(200);

      expect(res.body.items.length).toBeGreaterThan(0);
      for (const p of res.body.items)
        expect(p.status).toBe(PaymentStatus.REFUNDED);
      expect(res.body.totals.collected).toBe(res.body.totals.refunded);
    });

    it('404 for the staff of another casino (casino existence not revealed)', async () => {
      await otherStaff.get(`/api/casinos/${casinoId}/payments`).expect(404);
    });

    it('404 for a plain player', async () => {
      const { agent } = await playerWithIntent('nosy');
      await agent.get(`/api/casinos/${casinoId}/payments`).expect(404);
    });

    it.each([
      ['status=PAID'],
      ['from=2026-13-01'],
      ['from=2026-12-05&to=2026-12-04'],
    ])('400 on an invalid filter (%s)', async (query) => {
      await staff.get(`/api/casinos/${casinoId}/payments?${query}`).expect(400);
    });
  });
});
