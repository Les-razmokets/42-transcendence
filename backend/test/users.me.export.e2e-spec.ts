import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  CasinoRole,
  PaymentStatus,
  PokerVariant,
  ReservationStatus,
} from '../src/generated/prisma/client';

/*
 * GET /api/users/me/export (RGPD, droit d'accès / portabilité), écrit à partir
 * du ticket, pas du code :
 *  - réservé à l'utilisateur connecté (401 sans cookie, 401 si compte supprimé) ;
 *  - renvoie le profil de /users/me (avec hasPassword et memberships)
 *    + TOUTES ses réservations (tous statuts), chacune avec son paiement ou null ;
 *  - jamais le hash, deletedAt, ni les identifiants Stripe ;
 *  - jamais les données d'un autre utilisateur ;
 *  - lecture seule : l'appel ne modifie rien.
 * Nettoyage par préfixe : on ne vide pas la base.
 */

const PROFILE_KEYS = [
  'birthDate',
  'createdAt',
  'email',
  'firstName',
  'hasPassword',
  'id',
  'lastName',
  'memberships',
  'phone',
  'pseudo',
  'role',
  'updatedAt',
];
const EXPORT_KEYS = [...PROFILE_KEYS, 'reservations'].sort();
const RESERVATION_KEYS = [
  'arrivalAt',
  'cancelledAt',
  'createdAt',
  'id',
  'leftAt',
  'payment',
  'seatId',
  'seatedAt',
  'status',
  'updatedAt',
  'userId',
].sort();
const PAYMENT_KEYS = [
  'amount',
  'createdAt',
  'id',
  'paidAt',
  'refundedAt',
  'reservationId',
  'status',
].sort();

describe('GET /api/users/me/export (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  const PASSWORD = 'Correct-Horse-9-Battery!';
  // pseudo <= 20 caractères
  const prefix = `x${Date.now().toString(36)}`;
  const people = {
    me: { pseudo: `${prefix}-me`, email: `${prefix}-me@example.com` },
    other: { pseudo: `${prefix}-ot`, email: `${prefix}-ot@example.com` },
    empty: { pseudo: `${prefix}-em`, email: `${prefix}-em@example.com` },
  };
  type Person = keyof typeof people;

  const ids = {} as Record<Person, string>;
  const agents = {} as Record<Person, ReturnType<typeof request.agent>>;
  let casinoId: string;
  let seatIds: string[] = [];
  let nextSeat = 0;

  // réservations de "me", par statut
  const myResa = {} as Record<
    'old' | 'mid' | 'recent' | 'cancelled' | 'pending',
    string
  >;
  let otherResaId: string;

  const server = () => app.getHttpServer();
  const exportOf = (p: Person) => agents[p].get('/api/users/me/export');

  const DAY = 24 * 60 * 60 * 1000;
  const at = (days: number) => new Date(Date.now() + days * DAY);

  const reserve = (
    userId: string,
    status: ReservationStatus,
    createdAt: Date,
    extra: Record<string, unknown> = {},
  ) =>
    prisma.reservation.create({
      data: {
        userId,
        seatId: seatIds[nextSeat++],
        status,
        createdAt,
        arrivalAt: new Date(createdAt.getTime() + DAY),
        ...extra,
      },
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    for (const p of Object.keys(people) as Person[]) {
      const res = await request(server())
        .post('/api/auth/register')
        .send({
          firstName: 'Export',
          lastName: 'Test',
          birthDate: '1990-01-01',
          password: PASSWORD,
          ...people[p],
        })
        .expect(201);
      ids[p] = res.body.id;
      agents[p] = request.agent(server());
      await agents[p]
        .post('/api/auth/login')
        .send({ email: people[p].email, password: PASSWORD })
        .expect(200);
    }

    const casino = await prisma.casino.create({
      data: { name: `${prefix}-casino`, city: 'Test', address: `${prefix}-a` },
    });
    casinoId = casino.id;
    const table = await prisma.pokerTable.create({
      data: {
        casinoId,
        name: `${prefix}-t`,
        variant: PokerVariant.TEXAS_HOLDEM,
        smallBlind: 1,
        bigBlind: 2,
        maxSeats: 10,
        seats: {
          createMany: {
            data: Array.from({ length: 10 }, (_, i) => ({ seatNumber: i + 1 })),
          },
        },
      },
      include: { seats: true },
    });
    seatIds = table.seats.map((s) => s.id);

    await prisma.membership.create({
      data: { userId: ids.me, casinoId, role: CasinoRole.FLOOR },
    });

    // Insérées dans le désordre exprès : l'export doit les trier.
    myResa.mid = (
      await reserve(ids.me, ReservationStatus.COMPLETED, at(-20), {
        seatedAt: at(-19),
        leftAt: at(-19),
      })
    ).id;
    myResa.recent = (
      await reserve(ids.me, ReservationStatus.CONFIRMED, at(-1))
    ).id;
    myResa.old = (await reserve(ids.me, ReservationStatus.EXPIRED, at(-60))).id;
    myResa.cancelled = (
      await reserve(ids.me, ReservationStatus.CANCELLED, at(-10), {
        cancelledAt: at(-9),
      })
    ).id;
    myResa.pending = (
      await reserve(ids.me, ReservationStatus.PENDING_PAYMENT, at(-5))
    ).id;

    await prisma.payment.create({
      data: {
        reservationId: myResa.recent,
        amount: 2000,
        status: PaymentStatus.SUCCEEDED,
        stripePaymentIntentId: `pi_${prefix}_secret_recent`,
        paidAt: at(-1),
      },
    });
    await prisma.payment.create({
      data: {
        reservationId: myResa.cancelled,
        amount: 1500,
        status: PaymentStatus.REFUNDED,
        stripePaymentIntentId: `pi_${prefix}_secret_cancel`,
        stripeRefundId: `re_${prefix}_secret_refund`,
        paidAt: at(-10),
        refundedAt: at(-9),
      },
    });

    // Une réservation d'un AUTRE joueur, dans le même casino où "me" est FLOOR.
    otherResaId = (
      await reserve(ids.other, ReservationStatus.CONFIRMED, at(-2))
    ).id;
    await prisma.payment.create({
      data: {
        reservationId: otherResaId,
        amount: 999,
        status: PaymentStatus.SUCCEEDED,
        stripePaymentIntentId: `pi_${prefix}_other`,
      },
    });
  });

  afterAll(async () => {
    const users = { pseudo: { startsWith: `${prefix}-` } };
    await prisma.payment.deleteMany({
      where: { reservation: { user: users } },
    });
    await prisma.reservation.deleteMany({ where: { user: users } });
    await prisma.membership.deleteMany({ where: { casinoId } });
    await prisma.seat.deleteMany({ where: { table: { casinoId } } });
    await prisma.pokerTable.deleteMany({ where: { casinoId } });
    await prisma.casino.deleteMany({ where: { id: casinoId } });
    await prisma.user.deleteMany({ where: users });
    await app?.close();
  });

  describe('access', () => {
    it('401 without a cookie', async () => {
      await request(server()).get('/api/users/me/export').expect(401);
    });

    it('200 for a logged-in user', async () => {
      await exportOf('me').expect(200);
    });

    it('is not swallowed by GET /users/:id', async () => {
      const res = await exportOf('me').expect(200);
      expect(res.body).toHaveProperty('reservations');
      expect(Object.keys(res.body)).not.toEqual(['pseudo']);
    });

    it('401 once the account is deleted, even with the old cookie', async () => {
      const agent = request.agent(server());
      const tmp = {
        pseudo: `${prefix}-dl`,
        email: `${prefix}-dl@example.com`,
      };
      await request(server())
        .post('/api/auth/register')
        .send({
          firstName: 'Gone',
          lastName: 'Soon',
          birthDate: '1990-01-01',
          password: PASSWORD,
          ...tmp,
        })
        .expect(201);
      await agent
        .post('/api/auth/login')
        .send({ email: tmp.email, password: PASSWORD })
        .expect(200);
      await agent.get('/api/users/me/export').expect(200);

      await prisma.user.update({
        where: { email: tmp.email },
        data: { deletedAt: new Date() },
      });

      await agent.get('/api/users/me/export').expect(401);
    });
  });

  describe('shape', () => {
    it('has exactly the profile keys + reservations', async () => {
      const res = await exportOf('me').expect(200);
      expect(Object.keys(res.body).sort()).toEqual(EXPORT_KEYS);
    });

    it('the profile part is identical to GET /users/me', async () => {
      const exp = await exportOf('me').expect(200);
      const me = await agents.me.get('/api/users/me').expect(200);
      const { reservations: _r, ...profile } = exp.body;
      expect(profile).toEqual(me.body);
    });

    it('each reservation has exactly the reservation keys + payment', async () => {
      const res = await exportOf('me').expect(200);
      expect(res.body.reservations.length).toBeGreaterThan(0);
      for (const r of res.body.reservations)
        expect(Object.keys(r).sort()).toEqual(RESERVATION_KEYS);
    });

    it('each payment has exactly the public payment keys', async () => {
      const res = await exportOf('me').expect(200);
      const payments = res.body.reservations
        .map((r: { payment: unknown }) => r.payment)
        .filter(Boolean);
      expect(payments).toHaveLength(2);
      for (const p of payments)
        expect(Object.keys(p).sort()).toEqual(PAYMENT_KEYS);
    });

    it('dates are ISO strings', async () => {
      const res = await exportOf('me').expect(200);
      const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
      expect(res.body.createdAt).toMatch(iso);
      for (const r of res.body.reservations) {
        expect(r.createdAt).toMatch(iso);
        expect(r.arrivalAt).toMatch(iso);
      }
    });

    it('a user with no reservation gets an empty list, key present', async () => {
      const res = await exportOf('empty').expect(200);
      expect(res.body.reservations).toEqual([]);
      expect(res.body.memberships).toEqual([]);
    });
  });

  describe('content', () => {
    it('contains ALL my reservations, whatever their status', async () => {
      const res = await exportOf('me').expect(200);
      const got = res.body.reservations.map((r: { id: string }) => r.id);
      expect(got.sort()).toEqual(Object.values(myResa).sort());
    });

    it('sorted from the most recent to the oldest', async () => {
      const res = await exportOf('me').expect(200);
      expect(res.body.reservations.map((r: { id: string }) => r.id)).toEqual([
        myResa.recent,
        myResa.pending,
        myResa.cancelled,
        myResa.mid,
        myResa.old,
      ]);
    });

    it('a reservation without payment has payment: null (key present)', async () => {
      const res = await exportOf('me').expect(200);
      const pending = res.body.reservations.find(
        (r: { id: string }) => r.id === myResa.pending,
      );
      expect(pending).toHaveProperty('payment', null);
    });

    it('a paid reservation carries its payment with the right values', async () => {
      const res = await exportOf('me').expect(200);
      const cancelled = res.body.reservations.find(
        (r: { id: string }) => r.id === myResa.cancelled,
      );
      expect(cancelled.status).toBe(ReservationStatus.CANCELLED);
      expect(cancelled.cancelledAt).not.toBeNull();
      expect(cancelled.payment).toMatchObject({
        reservationId: myResa.cancelled,
        amount: 1500,
        status: PaymentStatus.REFUNDED,
      });
      expect(cancelled.payment.refundedAt).not.toBeNull();
    });

    it('includes my memberships and hasPassword', async () => {
      const res = await exportOf('me').expect(200);
      expect(res.body.hasPassword).toBe(true);
      expect(res.body.memberships).toEqual([
        { casinoId, casinoName: `${prefix}-casino`, role: CasinoRole.FLOOR },
      ]);
    });
  });

  describe('privacy', () => {
    it('never leaks the password hash or deletedAt', async () => {
      const res = await exportOf('me').expect(200);
      expect(JSON.stringify(res.body)).not.toMatch(
        /argon2|passwordHash|deletedAt/,
      );
    });

    it('never leaks Stripe identifiers', async () => {
      const res = await exportOf('me').expect(200);
      const text = JSON.stringify(res.body);
      expect(text).not.toMatch(/stripe|pi_|re_/i);
      expect(text).not.toContain('secret');
    });

    it("never contains another user's reservation, even in a casino where I am staff", async () => {
      const res = await exportOf('me').expect(200);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(otherResaId);
      expect(text).not.toContain(ids.other);
      expect(text).not.toContain(people.other.pseudo);
    });

    it('every reservation belongs to me', async () => {
      const res = await exportOf('me').expect(200);
      for (const r of res.body.reservations) expect(r.userId).toBe(ids.me);
    });

    it('the other user only gets their own data', async () => {
      const res = await exportOf('other').expect(200);
      expect(res.body.id).toBe(ids.other);
      expect(res.body.reservations.map((r: { id: string }) => r.id)).toEqual([
        otherResaId,
      ]);
    });
  });

  describe('read-only', () => {
    it('exporting twice gives the same result and changes nothing in the DB', async () => {
      const before = await prisma.reservation.findMany({
        where: { userId: ids.me },
        include: { payment: true },
        orderBy: { id: 'asc' },
      });
      const a = await exportOf('me').expect(200);
      const b = await exportOf('me').expect(200);
      const after = await prisma.reservation.findMany({
        where: { userId: ids.me },
        include: { payment: true },
        orderBy: { id: 'asc' },
      });

      expect(a.body).toEqual(b.body);
      expect(after).toEqual(before);
    });
  });
});
