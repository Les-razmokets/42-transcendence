import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  CasinoRole,
  PaymentStatus,
  PokerVariant,
  ReservationStatus,
  Role,
} from '../src/generated/prisma/enums';

// Fixed past period (winter: casino day = 04:00Z to 04:00Z the next day).
describe('GET /casinos/:casinoId/stats (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let casinoId: string;
  let otherCasinoId: string;
  let emptyCasinoId: string;
  let tableA: { id: string; name: string };
  let tableB: { id: string; name: string };
  let otherTable: { id: string; name: string };
  let staff: ReturnType<typeof request.agent>;

  const prefix = `sta${Date.now().toString(36)}`;
  const PASSWORD = 'Correct-Horse-9-Battery!';
  const PERIOD = 'from=2026-11-02&to=2026-11-04';
  const SEATS = 8;

  // Serveur HTTP de l'application de test.
  const server = () => app.getHttpServer();
  // Email unique à ce fichier de test.
  const email = (name: string) => `${prefix}-${name}@test.local`;
  // URL des statistiques d'un casino sur une période.
  const url = (query = PERIOD, id = casinoId) =>
    `/api/casinos/${id}/stats?${query}`;
  // URL de l'export CSV des statistiques.
  const exportUrl = (query = PERIOD) =>
    `/api/casinos/${casinoId}/stats/export?${query}`;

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

  // Crée un casino directement en base et renvoie son id.
  const createCasino = async (name: string) => {
    const casino = await prisma.casino.create({
      data: {
        name: `${prefix}-${name}`,
        city: 'Test',
        address: `${prefix}-${name}-address`,
      },
    });
    return casino.id;
  };

  // Crée une table et ses places directement en base, supprimée si demandé.
  const createTable = (tableCasinoId: string, name: string, deleted = false) =>
    prisma.pokerTable.create({
      data: {
        casinoId: tableCasinoId,
        name: `${prefix}-${name}`,
        variant: PokerVariant.TEXAS_HOLDEM,
        smallBlind: 1,
        bigBlind: 2,
        maxSeats: SEATS,
        deletedAt: deleted ? new Date() : null,
        seats: {
          createMany: {
            data: Array.from({ length: SEATS }, (_, i) => ({
              seatNumber: i + 1,
            })),
          },
        },
      },
    });

  // One seat and one player per booking: never two active ones on the same day.
  let bookingCounter = 0;
  // Crée une réservation et son paiement directement en base, aux dates
  // voulues.
  const book = async (
    tableId: string,
    status: ReservationStatus,
    arrivalAt: string,
    payment: {
      amount: number;
      status: PaymentStatus;
      createdAt: string;
      refunded?: boolean;
    },
  ) => {
    bookingCounter += 1;
    const n = bookingCounter;
    const seat = await prisma.seat.findUniqueOrThrow({
      where: { tableId_seatNumber: { tableId, seatNumber: n } },
    });
    const userId = await register(`player${n}`);
    await prisma.reservation.create({
      data: {
        userId,
        seatId: seat.id,
        status,
        arrivalAt: new Date(arrivalAt),
        payment: {
          create: {
            amount: payment.amount,
            status: payment.status,
            createdAt: new Date(payment.createdAt),
            stripePaymentIntentId: `pi_${prefix}_${n}`,
            stripeRefundId: payment.refunded ? `re_${prefix}_${n}` : null,
          },
        },
      },
    });
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    casinoId = await createCasino('casino');
    otherCasinoId = await createCasino('other');
    emptyCasinoId = await createCasino('empty');
    tableA = await createTable(casinoId, 'a');
    tableB = await createTable(casinoId, 'b', true);
    otherTable = await createTable(otherCasinoId, 'c');

    const { SUCCEEDED, REFUNDED, PENDING } = PaymentStatus;
    await book(tableA.id, ReservationStatus.COMPLETED, '2026-11-02T19:00:00Z', {
      amount: 30000,
      status: SUCCEEDED,
      createdAt: '2026-11-02T10:00:00Z',
    });
    // arrival at 02:00 in Paris on the 4th: casino day of the 3rd
    await book(tableA.id, ReservationStatus.NO_SHOW, '2026-11-04T01:00:00Z', {
      amount: 20000,
      status: REFUNDED,
      createdAt: '2026-11-02T11:00:00Z',
      refunded: true,
    });
    // refund sent, not confirmed by Stripe yet; paid at 02:00 in Paris
    await book(tableB.id, ReservationStatus.CANCELLED, '2026-11-04T19:00:00Z', {
      amount: 10000,
      status: SUCCEEDED,
      createdAt: '2026-11-04T01:00:00Z',
      refunded: true,
    });
    // not a real booking, but the money did move
    await book(tableA.id, ReservationStatus.EXPIRED, '2026-11-03T19:00:00Z', {
      amount: 15000,
      status: REFUNDED,
      createdAt: '2026-11-03T10:00:00Z',
      refunded: true,
    });
    await book(
      tableA.id,
      ReservationStatus.PENDING_PAYMENT,
      '2026-11-03T20:00:00Z',
      { amount: 12000, status: PENDING, createdAt: '2026-11-03T11:00:00Z' },
    );
    // paid in the period, arrival after it
    await book(tableB.id, ReservationStatus.COMPLETED, '2026-11-10T19:00:00Z', {
      amount: 40000,
      status: SUCCEEDED,
      createdAt: '2026-11-04T12:00:00Z',
    });
    // exactly the end bound: 05:00 in Paris on the 5th, excluded
    await book(tableA.id, ReservationStatus.COMPLETED, '2026-11-05T04:00:00Z', {
      amount: 99999,
      status: SUCCEEDED,
      createdAt: '2026-11-05T04:00:00Z',
    });
    await book(
      otherTable.id,
      ReservationStatus.COMPLETED,
      '2026-11-03T19:00:00Z',
      { amount: 77777, status: SUCCEEDED, createdAt: '2026-11-03T10:00:00Z' },
    );

    const floorId = await register('floor');
    const otherId = await register('otherowner');
    await prisma.membership.createMany({
      data: [
        { userId: floorId, casinoId, role: CasinoRole.FLOOR },
        { userId: floorId, casinoId: emptyCasinoId, role: CasinoRole.FLOOR },
        { userId: otherId, casinoId: otherCasinoId, role: CasinoRole.OWNER },
      ],
    });
    staff = await loggedInAgent('floor');
  });

  // Other suites wipe ALL users: nothing may survive (onDelete: Restrict).
  afterAll(async () => {
    const casinos = { in: [casinoId, otherCasinoId, emptyCasinoId] };
    const seat = { table: { casinoId: casinos } };
    await prisma.payment.deleteMany({ where: { reservation: { seat } } });
    await prisma.reservation.deleteMany({ where: { seat } });
    await prisma.membership.deleteMany({ where: { casinoId: casinos } });
    await prisma.seat.deleteMany({ where: { table: { casinoId: casinos } } });
    await prisma.pokerTable.deleteMany({ where: { casinoId: casinos } });
    await prisma.casino.deleteMany({ where: { id: casinos } });
    await prisma.user.deleteMany({
      where: { email: { startsWith: `${prefix}-` } },
    });
    await app.close();
  });

  describe('statistics', () => {
    it('computes totals, byDay, byTable and byStatus over the period', async () => {
      const { body } = await staff.get(url()).expect(200);

      expect(body.totals).toEqual({
        reservations: 3,
        collected: 115000,
        refunded: 45000,
        net: 70000,
        noShowRate: 0.5,
      });
      expect(body.byDay).toEqual([
        {
          day: '2026-11-02',
          reservations: 1,
          collected: 50000,
          refunded: 20000,
        },
        {
          day: '2026-11-03',
          reservations: 1,
          collected: 25000,
          refunded: 25000,
        },
        { day: '2026-11-04', reservations: 1, collected: 40000, refunded: 0 },
      ]);
      // the deleted table B keeps its history
      expect(body.byTable).toHaveLength(2);
      expect(body.byTable).toEqual(
        expect.arrayContaining([
          {
            tableId: tableA.id,
            name: tableA.name,
            reservations: 2,
            net: 30000,
          },
          {
            tableId: tableB.id,
            name: tableB.name,
            reservations: 1,
            net: 40000,
          },
        ]),
      );
      expect(body.byStatus).toHaveLength(5);
      expect(body.byStatus).toEqual(
        expect.arrayContaining(
          [
            'PENDING_PAYMENT',
            'COMPLETED',
            'CANCELLED',
            'NO_SHOW',
            'EXPIRED',
          ].map((status) => ({ status, count: 1 })),
        ),
      );
    });

    it('same collected and refunded as GET /payments', async () => {
      const stats = await staff.get(url()).expect(200);
      const payments = await staff
        .get(`/api/casinos/${casinoId}/payments?${PERIOD}`)
        .expect(200);

      expect(stats.body.totals).toMatchObject(payments.body.totals);
    });

    it('tableId filters everything, deleted table included', async () => {
      const { body } = await staff
        .get(url(`${PERIOD}&tableId=${tableB.id}`))
        .expect(200);

      expect(body.totals).toEqual({
        reservations: 1,
        collected: 50000,
        refunded: 10000,
        net: 40000,
        noShowRate: 0,
      });
      expect(body.byTable.map((t: { tableId: string }) => t.tableId)).toEqual([
        tableB.id,
      ]);
      expect(body.byStatus).toEqual([{ status: 'CANCELLED', count: 1 }]);
    });

    it('casino without data, no filter: 30 days at 0 and empty lists', async () => {
      const { body } = await staff.get(url('', emptyCasinoId)).expect(200);

      expect(body.totals).toEqual({
        reservations: 0,
        collected: 0,
        refunded: 0,
        net: 0,
        noShowRate: 0,
      });
      expect(body.byDay).toHaveLength(30);
      expect(body.byTable).toEqual([]);
      expect(body.byStatus).toEqual([]);
    });

    it('no personal data, no Stripe id', async () => {
      const { text } = await staff.get(url()).expect(200);

      expect(text).not.toContain('@test.local');
      expect(text).not.toContain('player');
      expect(text).not.toContain(`pi_${prefix}`);
      expect(text).not.toContain(`re_${prefix}`);
    });
  });

  describe('CSV export', () => {
    it('downloads the same days and figures as the JSON', async () => {
      const { body } = await staff.get(url()).expect(200);
      const res = await staff.get(exportUrl()).expect(200);

      expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="stats_2026-11-02_2026-11-04.csv"',
      );
      const [header, ...lines] = res.text.split('\r\n');
      const columns = header.split(',');
      expect(columns).toEqual(['day', 'reservations', 'collected', 'refunded']);
      expect(lines).toEqual(
        body.byDay.map((row: Record<string, unknown>) =>
          columns.map((column) => row[column]).join(','),
        ),
      );
    });

    it('applies the tableId filter', async () => {
      const res = await staff
        .get(exportUrl(`${PERIOD}&tableId=${tableB.id}`))
        .expect(200);

      expect(res.text.split('\r\n').slice(1)).toEqual([
        '2026-11-02,0,0,0',
        '2026-11-03,0,10000,10000',
        '2026-11-04,1,40000,0',
      ]);
    });

    it('an error is plain JSON, not a file', async () => {
      const res = await staff
        .get(exportUrl('from=2026-11-05&to=2026-11-04'))
        .expect(400);

      expect(res.headers['content-type']).toContain('application/json');
      expect(res.headers['content-disposition']).toBeUndefined();
    });

    it('401 without a session, 404 for a plain player', async () => {
      await request(server()).get(exportUrl()).expect(401);
      const agent = await loggedInAgent('player1');
      await agent.get(exportUrl()).expect(404);
    });
  });

  describe('access', () => {
    it('401 without a session', async () => {
      await request(server()).get(url()).expect(401);
    });

    it('404 for the owner of another casino', async () => {
      const agent = await loggedInAgent('otherowner');
      await agent.get(url()).expect(404);
    });

    it('404 for a plain player', async () => {
      const agent = await loggedInAgent('player1');
      await agent.get(url()).expect(404);
    });

    it('404 when the casino does not exist', async () => {
      await staff.get(url(PERIOD, randomUUID())).expect(404);
    });

    it('200 for an ADMIN who is not a member', async () => {
      const id = await register('admin');
      await prisma.user.update({ where: { id }, data: { role: Role.ADMIN } });
      const agent = await loggedInAgent('admin');
      await agent.get(url()).expect(200);
    });
  });

  describe('filters', () => {
    it('404 when the table belongs to another casino', async () => {
      await staff.get(url(`${PERIOD}&tableId=${otherTable.id}`)).expect(404);
    });

    it.each([
      ['from=2026-13-01'],
      ['from=2026-02-30&to=2026-03-05'],
      ['to=04/11/2026'],
      ['from=2026-11-05&to=2026-11-04'],
      ['from=2026-08-01&to=2026-11-04'],
      ['tableId=not-a-uuid'],
    ])('400 on an invalid filter (%s)', async (query) => {
      await staff.get(url(query)).expect(400);
    });
  });
});
