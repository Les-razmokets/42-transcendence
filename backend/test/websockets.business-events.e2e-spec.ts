import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
  jest,
} from '@jest/globals';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import type Stripe from 'stripe';
import { io, Socket as ClientSocket } from 'socket.io-client';
import { tableSchema } from '@transcendence/shared';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { COOKIE_NAME } from '../src/auth/utils/cookie';
import { WebsocketsGateway } from '../src/websockets/websockets.gateway';
import { ReservationsService } from '../src/reservations/reservations.service';
import { PaymentsService } from '../src/payments/payments.service';
import { TablesService } from '../src/tables/tables.service';
import { tableRoom } from '../src/websockets/utils/rooms';
import {
  casinoDay,
  casinoDayStart,
  isCasinoClosed,
} from '../src/reservations/casino-day';
import {
  CasinoRole,
  PaymentStatus,
  ReservationStatus,
} from '../src/generated/prisma/client';

/*
 * Issue 5, end to end: a real HTTP change -> a real socket message.
 * Real AppModule, real EventEmitter, real sockets, real DB.
 *
 * Rules under test (from the plan, not from the code):
 *  - every table transition (walk-in, check-in, leave, PATCH state, PUT) ->
 *    `table:state` with the FULL table state (same shape as the HTTP GET, money
 *    included) to the table room AND the casino staff room;
 *  - a socket in both rooms gets it ONCE;
 *  - other tables, other casinos, sockets in no room: nothing;
 *  - refused transitions (404, 409, 403): nothing;
 *  - a reservation or payment change -> `stats:changed { casinoId }` to the staff
 *    room of THAT casino only, plus a `table:state` of its table (TSK-99: the
 *    seat's `reserved` may have changed);
 *  - a seat with a PENDING_PAYMENT or CONFIRMED reservation on the current
 *    casino day is `reserved: true` in the GET and in every `table:state`;
 *  - DELETE -> `table:removed { tableId }` to both rooms, then the table room is empty;
 *  - TSK-101: every authenticated socket is in the `lobby` room on connect (no
 *    join). Every table change -> `lobby:table` (full table, same as the GET,
 *    whatever its status) as a SEPARATE event, never a `table:state` to the
 *    lobby; DELETE -> `lobby:table-removed { tableId }`; refused change: nothing;
 *  - 5 a.m. close -> `casino:day-reset` (no payload) to EVERY socket;
 *  - a broken socket layer never turns a committed HTTP change into an error.
 *
 * Messages are asynchronous: the HTTP response comes BEFORE the socket message,
 * so every check waits for the event (or waits a fixed window to prove silence).
 * Run: docker compose run --build --rm backend npm run test:e2e -- websockets
 */

const PASSWORD = 'Correct-Horse-9-Battery!';
const USERS = {
  ownerA: { email: 'ws.biz.ownera@example.com', pseudo: 'wsbizownera' },
  floorA: { email: 'ws.biz.floora@example.com', pseudo: 'wsbizfloora' },
  floorB: { email: 'ws.biz.floorb@example.com', pseudo: 'wsbizfloorb' },
  player: { email: 'ws.biz.player@example.com', pseudo: 'wsbizplayer' },
  other: { email: 'ws.biz.other@example.com', pseudo: 'wsbizother' },
} as const;
type UserKey = keyof typeof USERS;
const EMAILS = Object.values(USERS).map((u) => u.email);
const TAG = 'ws-biz-e2e';
const ACK_MS = 3000;
const EVENT_MS = 2000; // max wait for a message that must come
const SILENCE_MS = 400; // window that must stay silent

type Ack = { ok: boolean; code?: string; snapshot?: TableMsg };
type TableMsg = {
  id: string;
  casinoId: string;
  status: string;
  moneyOnTable: number;
  smallBlind: number;
  bigBlind: number;
  name: string;
  seats: {
    id: string;
    seatNumber: number;
    status: string;
    reserved: boolean;
  }[];
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('WebSocket business events (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let gateway: WebsocketsGateway;
  let reservations: ReservationsService;
  let payments: PaymentsService;
  let tables: TablesService;
  let url: string;
  let ORIGIN: string;
  const opened: ClientSocket[] = [];
  const logged = {} as Record<UserKey, { id: string; token: string }>;

  let casinoA: string;
  let casinoB: string;

  const cookieValue = (setCookie: string[] | string | undefined) => {
    const list = Array.isArray(setCookie) ? setCookie : [setCookie ?? ''];
    const line = list.find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(line).toBeDefined();
    return (line as string).split(';')[0].slice(COOKIE_NAME.length + 1);
  };

  const registerAndLogin = async (key: UserKey) => {
    const { email, pseudo } = USERS[key];
    await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({
        firstName: 'Ws',
        lastName: 'Biz',
        pseudo,
        email,
        password: PASSWORD,
        birthDate: '1990-01-01',
      })
      .expect(201);
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return {
      id: (res.body as { id: string }).id,
      token: cookieValue(res.headers['set-cookie']),
    };
  };

  const http = (who: UserKey) => {
    const agent = request(app.getHttpServer());
    const cookie = `${COOKIE_NAME}=${logged[who].token}`;
    return {
      get: (path: string) => agent.get(`/api${path}`).set('Cookie', cookie),
      patch: (path: string, body: object) =>
        agent.patch(`/api${path}`).set('Cookie', cookie).send(body),
      put: (path: string, body: object) =>
        agent.put(`/api${path}`).set('Cookie', cookie).send(body),
      post: (path: string, body: object = {}) =>
        agent.post(`/api${path}`).set('Cookie', cookie).send(body),
      delete: (path: string) =>
        agent.delete(`/api${path}`).set('Cookie', cookie),
    };
  };

  const connectAs = (key: UserKey) =>
    new Promise<ClientSocket>((resolve, reject) => {
      const socket = io(url, {
        transports: ['websocket'],
        extraHeaders: {
          origin: ORIGIN,
          cookie: `${COOKIE_NAME}=${logged[key].token}`,
        },
        reconnection: false,
        forceNew: true,
        timeout: 4000,
      });
      opened.push(socket);
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
    });

  const ask = (socket: ClientSocket, event: string, payload: unknown) =>
    socket.timeout(ACK_MS).emitWithAck(event, payload) as Promise<Ack>;

  const watchTable = async (
    who: UserKey,
    casinoId: string,
    tableId: string,
  ) => {
    const s = await connectAs(who);
    await expect(
      ask(s, 'table:join', { casinoId, tableId }),
    ).resolves.toMatchObject({ ok: true, snapshot: { id: tableId } });
    return s;
  };
  const watchStaff = async (who: UserKey, casinoId: string) => {
    const s = await connectAs(who);
    await expect(ask(s, 'staff:join', { casinoId })).resolves.toStrictEqual({
      ok: true,
    });
    return s;
  };

  // Start listening BEFORE the HTTP call, so a fast message is not missed.
  const next = <T = unknown>(socket: ClientSocket, event: string) =>
    new Promise<T[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.off(event, onEvent);
        reject(new Error(`no "${event}" within ${EVENT_MS} ms`));
      }, EVENT_MS);
      const onEvent = (...args: unknown[]) => {
        clearTimeout(timer);
        socket.off(event, onEvent);
        resolve(args as T[]);
      };
      socket.on(event, onEvent);
    });

  // Collects everything a socket receives for `ms`.
  // TSK-101: every socket is in the lobby room, so every table change also
  // sends it `lobby:*`. Ignored by default: the older tests are about the table
  // and staff rooms. The lobby tests pass { lobby: true } to see everything.
  const record = (
    socket: ClientSocket,
    ms = SILENCE_MS,
    { lobby = false }: { lobby?: boolean } = {},
  ) => {
    const got: { event: string; args: unknown[] }[] = [];
    const onAny = (event: string, ...args: unknown[]) => {
      if (!lobby && event.startsWith('lobby:')) return;
      got.push({ event, args });
    };
    socket.onAny(onAny);
    return {
      done: async () => {
        await sleep(ms);
        socket.offAny(onAny);
        return got;
      },
    };
  };

  const idsIn = async (room: string) =>
    (await gateway.server.in(room).fetchSockets()).map((s) => s.id);

  // ---------------------------------------------------------------- fixtures
  const createCasino = async (suffix: string) =>
    (
      await prisma.casino.create({
        data: {
          name: `${TAG} ${suffix}`,
          city: 'Lausanne',
          address: `${TAG} ${suffix} street`,
        },
      })
    ).id;

  let tableCount = 0;
  const createTable = async (casinoId: string, maxSeats = 6) => {
    tableCount += 1;
    const t = await prisma.pokerTable.create({
      data: {
        casinoId,
        name: `${TAG} table ${tableCount}`,
        variant: 'TEXAS_HOLDEM',
        smallBlind: 1,
        bigBlind: 2,
        maxSeats,
        seats: {
          createMany: {
            data: Array.from({ length: maxSeats }, (_, i) => ({
              seatNumber: i + 1,
            })),
          },
        },
      },
      include: { seats: true },
    });
    return { id: t.id, seats: t.seats };
  };

  const createReservation = async (
    seatId: string,
    status: ReservationStatus,
    arrivalAt = new Date(),
    createdAt?: Date,
  ) =>
    (
      await prisma.reservation.create({
        data: {
          userId: logged.player.id,
          seatId,
          status,
          arrivalAt,
          ...(createdAt && { createdAt }),
        },
      })
    ).id;

  // A bookable arrival on the CURRENT casino day: in 2 minutes, or 08:30 Paris
  // if that falls in the 5-8 a.m. closing. (Only wrong in the last 2 minutes
  // before 5 a.m., when the casino day itself changes.)
  const todayArrival = () => {
    const soon = new Date(Date.now() + 2 * 60 * 1000);
    if (!isCasinoClosed(soon)) return soon;
    return new Date(
      casinoDayStart(casinoDay(soon)).getTime() + 3.5 * 60 * 60 * 1000,
    );
  };

  const cleanFixtures = async () => {
    const inTag = { casino: { name: { startsWith: TAG } } };
    await prisma.payment.deleteMany({
      where: { reservation: { seat: { table: inTag } } },
    });
    await prisma.reservation.deleteMany({
      where: { seat: { table: inTag } },
    });
    await prisma.seat.deleteMany({ where: { table: inTag } });
    await prisma.membership.deleteMany({ where: inTag });
    await prisma.pokerTable.deleteMany({ where: inTag });
    await prisma.casino.deleteMany({ where: { name: { startsWith: TAG } } });
  };
  const cleanUsers = () =>
    prisma.user.deleteMany({ where: { email: { in: EMAILS } } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureApp(app);
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    url = `http://127.0.0.1:${port}`;
    prisma = app.get(PrismaService);
    gateway = app.get(WebsocketsGateway);
    reservations = app.get(ReservationsService);
    payments = app.get(PaymentsService);
    tables = app.get(TablesService);
    expect(process.env.FRONTEND_URL).toBeTruthy();
    ORIGIN = process.env.FRONTEND_URL as string;

    await cleanFixtures();
    await cleanUsers();
    casinoA = await createCasino('A');
    casinoB = await createCasino('B');
    for (const key of Object.keys(USERS) as UserKey[])
      logged[key] = await registerAndLogin(key);
    await prisma.membership.createMany({
      data: [
        { userId: logged.ownerA.id, casinoId: casinoA, role: CasinoRole.OWNER },
        { userId: logged.floorA.id, casinoId: casinoA, role: CasinoRole.FLOOR },
        { userId: logged.floorB.id, casinoId: casinoB, role: CasinoRole.FLOOR },
      ],
    });
  });

  // One ACTIVE reservation per player and casino day (partial unique index):
  // drop this test's reservations so the next one can create its own.
  afterEach(async () => {
    jest.restoreAllMocks();
    for (const s of opened.splice(0)) s.disconnect();
    await prisma.payment.deleteMany({
      where: {
        reservation: {
          seat: { table: { casino: { name: { startsWith: TAG } } } },
        },
      },
    });
    await prisma.reservation.deleteMany({
      where: { seat: { table: { casino: { name: { startsWith: TAG } } } } },
    });
    await sleep(50);
  });

  afterAll(async () => {
    await cleanFixtures();
    await cleanUsers();
    await app.close();
  });

  const walkIn = (tableId: string, seatNumber: number, status = 'OCCUPIED') =>
    http('floorA').patch(
      `/casinos/${casinoA}/tables/${tableId}/seats/${seatNumber}`,
      { status },
    );

  // ================================================================ table:state
  describe('a change reaches the right sockets', () => {
    it('walk-in -> the watcher gets the full state, seat now OCCUPIED', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const msg = next<TableMsg>(watcher, 'table:state');
      await walkIn(t.id, 3).expect(200);
      const [state] = await msg;
      expect(state.id).toBe(t.id);
      expect(state.seats.find((s) => s.seatNumber === 3)?.status).toBe(
        'OCCUPIED',
      );
      expect(state.seats.filter((s) => s.status === 'OCCUPIED')).toHaveLength(
        1,
      );
    });

    it('the message is the same shape and values as the HTTP GET right after', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const msg = next<TableMsg>(watcher, 'table:state');
      await walkIn(t.id, 1).expect(200);
      const [state] = await msg;
      const got = await http('player')
        .get(`/casinos/${casinoA}/tables/${t.id}`)
        .expect(200);
      expect(state).toStrictEqual(got.body);
    });

    it('the message carries exactly the contract keys, nothing from the DB row', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const msg = next<TableMsg>(watcher, 'table:state');
      await walkIn(t.id, 1).expect(200);
      const [state, ...extra] = await msg;
      expect(extra).toHaveLength(0);
      expect(Object.keys(state).sort()).toEqual(
        Object.keys(tableSchema.shape).sort(),
      );
      expect(() => tableSchema.strict().parse(state)).not.toThrow();
    });

    it('the staff of the casino gets it too, without joining the table room (E5)', async () => {
      const t = await createTable(casinoA);
      const staff = await watchStaff('floorA', casinoA);
      expect(await idsIn(tableRoom(t.id))).not.toContain(staff.id);
      const msg = next<TableMsg>(staff, 'table:state');
      await walkIn(t.id, 2).expect(200);
      const [state] = await msg;
      expect(state.id).toBe(t.id);
      expect(state.casinoId).toBe(casinoA);
    });

    it('a socket in BOTH the table room and the staff room gets it once', async () => {
      const t = await createTable(casinoA);
      const s = await watchTable('floorA', casinoA, t.id);
      await expect(
        ask(s, 'staff:join', { casinoId: casinoA }),
      ).resolves.toStrictEqual({ ok: true });
      const rec = record(s, 800);
      await walkIn(t.id, 4).expect(200);
      const got = await rec.done();
      expect(got.filter((g) => g.event === 'table:state')).toHaveLength(1);
    });

    it('two watchers of the same table both get it', async () => {
      const t = await createTable(casinoA);
      const a = await watchTable('player', casinoA, t.id);
      const b = await watchTable('other', casinoA, t.id);
      const msgs = Promise.all([
        next(a, 'table:state'),
        next(b, 'table:state'),
      ]);
      await walkIn(t.id, 5).expect(200);
      await expect(msgs).resolves.toHaveLength(2);
    });

    it('nobody else hears it: other table, other casino staff, socket in no room', async () => {
      const t = await createTable(casinoA);
      const other = await createTable(casinoA);
      const watcherOther = await watchTable('player', casinoA, other.id);
      const staffB = await watchStaff('floorB', casinoB);
      const idle = await connectAs('other');
      const recs = [record(watcherOther), record(staffB), record(idle)];
      await walkIn(t.id, 1).expect(200);
      for (const r of recs) expect(await r.done()).toEqual([]);
    });

    it('after table:leave, the socket hears nothing more from that table', async () => {
      const t = await createTable(casinoA);
      const s = await watchTable('player', casinoA, t.id);
      s.emit('table:leave', { tableId: t.id });
      await ask(s, 'staff:join', { casinoId: casinoB }); // acked round trip = leave processed
      const rec = record(s);
      await walkIn(t.id, 1).expect(200);
      expect(await rec.done()).toEqual([]);
    });
  });

  describe('every table transition sends the new state', () => {
    it('freeing a seat (walk-in back to FREE)', async () => {
      const t = await createTable(casinoA);
      await walkIn(t.id, 2).expect(200);
      const watcher = await watchTable('player', casinoA, t.id);
      const msg = next<TableMsg>(watcher, 'table:state');
      await walkIn(t.id, 2, 'FREE').expect(200);
      const [state] = await msg;
      expect(state.seats.every((s) => s.status === 'FREE')).toBe(true);
    });

    it('PATCH state with status AND money -> one message, both visible to a plain viewer', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const rec = record(watcher, 800);
      await http('floorA')
        .patch(`/casinos/${casinoA}/tables/${t.id}/state`, {
          status: 'PAUSED',
          moneyOnTable: 777,
        })
        .expect(200);
      const got = (await rec.done()).filter((g) => g.event === 'table:state');
      expect(got).toHaveLength(1);
      expect(got[0].args[0]).toMatchObject({
        status: 'PAUSED',
        moneyOnTable: 777,
      });
    });

    it('PATCH state with money only -> the watcher sees the new money', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const msg = next<TableMsg>(watcher, 'table:state');
      await http('floorA')
        .patch(`/casinos/${casinoA}/tables/${t.id}/state`, { moneyOnTable: 50 })
        .expect(200);
      const [state] = await msg;
      expect(state.moneyOnTable).toBe(50);
      expect(state.status).toBe('OPEN');
    });

    it('PUT (new blinds, fewer seats) -> new blinds, removed seats are gone', async () => {
      const t = await createTable(casinoA, 6);
      const watcher = await watchTable('player', casinoA, t.id);
      const msg = next<TableMsg>(watcher, 'table:state');
      await http('ownerA')
        .put(`/casinos/${casinoA}/tables/${t.id}`, {
          name: 'renamed',
          variant: 'TEXAS_HOLDEM',
          smallBlind: 5,
          bigBlind: 10,
          maxSeats: 4,
        })
        .expect(200);
      const [state] = await msg;
      expect(state).toMatchObject({
        name: 'renamed',
        smallBlind: 5,
        bigBlind: 10,
      });
      expect(state.seats.map((s) => s.seatNumber)).toEqual([1, 2, 3, 4]);
    });

    it('check-in of a reservation -> its seat becomes OCCUPIED', async () => {
      const t = await createTable(casinoA);
      const seat = t.seats.find((s) => s.seatNumber === 6)!;
      const resa = await createReservation(
        seat.id,
        ReservationStatus.CONFIRMED,
      );
      const watcher = await watchTable('other', casinoA, t.id);
      const msg = next<TableMsg>(watcher, 'table:state');
      await http('floorA')
        .post(`/casinos/${casinoA}/reservations/${resa}/seat`)
        .expect(200);
      const [state] = await msg;
      expect(state.seats.find((s) => s.seatNumber === 6)?.status).toBe(
        'OCCUPIED',
      );
    });

    it('leave of a seated reservation -> its seat becomes FREE', async () => {
      const t = await createTable(casinoA);
      const seat = t.seats.find((s) => s.seatNumber === 6)!;
      await prisma.seat.update({
        where: { id: seat.id },
        data: { status: 'OCCUPIED' },
      });
      const resa = await createReservation(seat.id, ReservationStatus.SEATED);
      const watcher = await watchTable('other', casinoA, t.id);
      const msg = next<TableMsg>(watcher, 'table:state');
      await http('floorA')
        .post(`/casinos/${casinoA}/reservations/${resa}/leave`)
        .expect(200);
      const [state] = await msg;
      expect(state.seats.find((s) => s.seatNumber === 6)?.status).toBe('FREE');
    });
  });

  // ====================================================== silence when refused
  describe('nothing is sent when nothing changed', () => {
    const expectSilence = async (
      tableId: string,
      act: () => Promise<unknown>,
    ) => {
      const watcher = await watchTable('player', casinoA, tableId);
      const staff = await watchStaff('floorA', casinoA);
      const recs = [record(watcher), record(staff)];
      await act();
      for (const r of recs) expect(await r.done()).toEqual([]);
    };

    it('walk-in on a PAUSED table (409)', async () => {
      const t = await createTable(casinoA);
      await prisma.pokerTable.update({
        where: { id: t.id },
        data: { status: 'PAUSED' },
      });
      await expectSilence(t.id, () => walkIn(t.id, 1).expect(409));
    });

    it('walk-in on a seat that does not exist (404)', async () => {
      const t = await createTable(casinoA);
      await expectSilence(t.id, () => walkIn(t.id, 99).expect(404));
    });

    it('a plain player trying to change the table (refused by the guard)', async () => {
      const t = await createTable(casinoA);
      await expectSilence(t.id, async () => {
        const res = await http('player').patch(
          `/casinos/${casinoA}/tables/${t.id}/state`,
          { status: 'PAUSED' },
        );
        expect(res.status).toBeGreaterThanOrEqual(400);
      });
    });

    it('FLOOR of ANOTHER casino trying to change the table (refused)', async () => {
      const t = await createTable(casinoA);
      await expectSilence(t.id, async () => {
        const res = await http('floorB').patch(
          `/casinos/${casinoA}/tables/${t.id}/seats/1`,
          { status: 'OCCUPIED' },
        );
        expect(res.status).toBeGreaterThanOrEqual(400);
      });
    });

    it('invalid body (400)', async () => {
      const t = await createTable(casinoA);
      await expectSilence(t.id, () =>
        http('floorA')
          .patch(`/casinos/${casinoA}/tables/${t.id}/state`, {
            moneyOnTable: -5,
          })
          .expect(400),
      );
    });

    it('a GET sends nothing', async () => {
      const t = await createTable(casinoA);
      await expectSilence(t.id, () =>
        http('player').get(`/casinos/${casinoA}/tables/${t.id}`).expect(200),
      );
    });
  });

  // ============================================================ table:removed
  describe('DELETE a table (E9)', () => {
    it('watcher and staff get table:removed { tableId }, never a table:state', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const staff = await watchStaff('floorA', casinoA);
      const recW = record(watcher, 800);
      const recS = record(staff, 800);
      await http('ownerA')
        .delete(`/casinos/${casinoA}/tables/${t.id}`)
        .expect(204);
      for (const got of [await recW.done(), await recS.done()]) {
        expect(got).toStrictEqual([
          { event: 'table:removed', args: [{ tableId: t.id }] },
        ]);
      }
    });

    it('afterwards the table room is empty, but the staff stays in its room', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const staff = await watchStaff('floorA', casinoA);
      const removed = next(watcher, 'table:removed');
      await http('ownerA')
        .delete(`/casinos/${casinoA}/tables/${t.id}`)
        .expect(204);
      await removed;
      await sleep(100);
      expect(await idsIn(tableRoom(t.id))).toEqual([]);
      const staffMsg = next(staff, 'table:state');
      const t2 = await createTable(casinoA);
      await walkIn(t2.id, 1).expect(200);
      await expect(staffMsg).resolves.toBeDefined();
    });

    it('the socket stays connected (removed from the room, not kicked)', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const removed = next(watcher, 'table:removed');
      await http('ownerA')
        .delete(`/casinos/${casinoA}/tables/${t.id}`)
        .expect(204);
      await removed;
      await sleep(100);
      expect(watcher.connected).toBe(true);
      const other = await createTable(casinoA);
      await expect(
        ask(watcher, 'table:join', { casinoId: casinoA, tableId: other.id }),
      ).resolves.toMatchObject({ ok: true, snapshot: { id: other.id } });
    });

    it('a refused DELETE (FLOOR is not OWNER) sends nothing and empties nothing', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const rec = record(watcher);
      const res = await http('floorA').delete(
        `/casinos/${casinoA}/tables/${t.id}`,
      );
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await rec.done()).toEqual([]);
      expect(await idsIn(tableRoom(t.id))).toContain(watcher.id);
    });
  });

  // ============================================================ stats:changed
  describe('stats:changed', () => {
    // Crée une réservation dans le casino A, avec un joueur qui regarde la
    // table et le staff des deux casinos à l'écoute.
    const setup = async (status: ReservationStatus) => {
      const t = await createTable(casinoA);
      const resa = await createReservation(t.seats[0].id, status);
      const watcher = await watchTable('player', casinoA, t.id);
      const staffA = await watchStaff('floorA', casinoA);
      const staffB = await watchStaff('floorB', casinoB);
      return { resa, watcher, staffA, staffB };
    };
    // Signal de statistiques attendu pour le casino A.
    const signal = () => ({
      event: 'stats:changed',
      args: [{ casinoId: casinoA }],
    });

    it('no-show: stats only to the staff of this casino, plus the table state (TSK-99)', async () => {
      const { resa, watcher, staffA, staffB } = await setup(
        ReservationStatus.CONFIRMED,
      );
      const recs = [record(staffA), record(watcher), record(staffB)];
      await http('floorA')
        .post(`/casinos/${casinoA}/reservations/${resa}/no-show`)
        .expect(200);
      const [gotStaffA, gotWatcher, gotStaffB] = await Promise.all(
        recs.map((r) => r.done()),
      );
      expect(gotStaffA.map((m) => m.event).sort()).toEqual([
        'stats:changed',
        'table:state',
      ]);
      expect(gotStaffA).toContainEqual(signal());
      expect(gotWatcher.map((m) => m.event)).toEqual(['table:state']);
      expect(gotStaffB).toEqual([]);
    });

    it('payment, then its refund: one signal each, none on a replay', async () => {
      const { resa, watcher, staffA, staffB } = await setup(
        ReservationStatus.PENDING_PAYMENT,
      );
      const intentId = `pi_${TAG}_${resa}`;
      await prisma.payment.create({
        data: {
          reservationId: resa,
          amount: 10000,
          status: PaymentStatus.PENDING,
          stripePaymentIntentId: intentId,
          // already known: charge.refunded never has to ask Stripe
          stripeRefundId: `re_${TAG}_${resa}`,
        },
      });
      const watched = record(watcher, 1500);
      const otherStaff = record(staffB, 1500);
      // Simule la réception d'un événement Stripe, sans passer par HTTP.
      const webhook = (type: string, object: Record<string, unknown>) =>
        payments.handleWebhookEvent({
          type,
          data: { object },
        } as unknown as Stripe.Event);
      // Simule un paiement réussi pour l'intent du test.
      const succeeded = () =>
        webhook('payment_intent.succeeded', {
          id: intentId,
          amount_received: 10000,
        });

      for (const act of [
        succeeded,
        () =>
          webhook('charge.refunded', {
            refunded: true,
            payment_intent: intentId,
          }),
      ]) {
        const rec = record(staffA);
        await act();
        const got = await rec.done();
        // TSK-99: the table state comes along with the stats signal
        expect(got.map((m) => m.event).sort()).toEqual([
          'stats:changed',
          'table:state',
        ]);
        expect(got).toContainEqual(signal());
      }
      const replay = record(staffA);
      await succeeded();
      expect(await replay.done()).toEqual([]);
      // payment then refund: one table state each, none on the replay
      expect((await watched.done()).map((m) => m.event)).toEqual([
        'table:state',
        'table:state',
      ]);
      expect(await otherStaff.done()).toEqual([]);
    });
  });

  // ============================================== reserved seat (TSK-99)
  describe('reserved seat (TSK-99)', () => {
    // Retrouve une place par son numéro dans l'état d'une table.
    const seatOf = (state: TableMsg, seatNumber: number) =>
      state.seats.find((s) => s.seatNumber === seatNumber)!;
    // Lit une table du casino A par l'API, en tant que `who`.
    const getTable = async (who: UserKey, tableId: string) =>
      (await http(who).get(`/casinos/${casinoA}/tables/${tableId}`).expect(200))
        .body as TableMsg;

    it('a player books (HTTP) -> watcher and staff get the seat reserved, the GET of another player agrees', async () => {
      const t = await createTable(casinoA);
      const seat = t.seats.find((s) => s.seatNumber === 3)!;
      const watcher = await watchTable('other', casinoA, t.id);
      const staffA = await watchStaff('floorA', casinoA);
      const forWatcher = next<TableMsg>(watcher, 'table:state');
      const forStaff = next<TableMsg>(staffA, 'table:state');

      await http('player')
        .post('/reservations', {
          seatId: seat.id,
          arrivalAt: todayArrival().toISOString(),
        })
        .expect(201);

      for (const [state] of [await forWatcher, await forStaff]) {
        expect(seatOf(state, 3)).toMatchObject({
          status: 'FREE',
          reserved: true,
        });
        expect(
          state.seats.filter((s) => s.reserved).map((s) => s.seatNumber),
        ).toEqual([3]);
      }
      const fromGet = await getTable('other', t.id);
      expect(seatOf(fromGet, 3).reserved).toBe(true);
    });

    it('who reserved is never exposed: a seat has exactly id, seatNumber, status, reserved', async () => {
      const t = await createTable(casinoA);
      await createReservation(
        t.seats[0].id,
        ReservationStatus.CONFIRMED,
        todayArrival(),
      );
      const fromGet = await getTable('other', t.id);
      for (const seat of fromGet.seats) {
        expect(Object.keys(seat).sort()).toEqual([
          'id',
          'reserved',
          'seatNumber',
          'status',
        ]);
      }
    });

    it('the lobby (GET all tables) carries reserved too', async () => {
      const t = await createTable(casinoA);
      await createReservation(
        t.seats[1].id,
        ReservationStatus.PENDING_PAYMENT,
        todayArrival(),
      );
      const res = await http('other')
        .get(`/casinos/${casinoA}/tables`)
        .expect(200);
      const lobbyTable = (res.body as TableMsg[]).find((x) => x.id === t.id)!;
      expect(
        lobbyTable.seats.filter((s) => s.reserved).map((s) => s.seatNumber),
      ).toEqual([2]);
    });

    it('the player cancels -> reserved back to false, live and in the GET', async () => {
      const t = await createTable(casinoA);
      const seat = t.seats[0];
      const resa = await createReservation(
        seat.id,
        ReservationStatus.CONFIRMED,
        todayArrival(),
      );
      expect(seatOf(await getTable('other', t.id), 1).reserved).toBe(true);
      const watcher = await watchTable('other', casinoA, t.id);
      const msg = next<TableMsg>(watcher, 'table:state');

      await http('player').delete(`/reservations/${resa}`).expect(200);

      const [state] = await msg;
      expect(seatOf(state, 1).reserved).toBe(false);
      expect(seatOf(await getTable('other', t.id), 1).reserved).toBe(false);
    });

    it('unpaid in time (payment cron) -> reserved back to false', async () => {
      const t = await createTable(casinoA);
      await createReservation(
        t.seats[0].id,
        ReservationStatus.PENDING_PAYMENT,
        todayArrival(),
        new Date(Date.now() - 20 * 60 * 1000), // created 20 min ago > 15 min
      );
      const watcher = await watchTable('other', casinoA, t.id);
      const msg = next<TableMsg>(watcher, 'table:state');

      await reservations.expirePendingPayments();

      const [state] = await msg;
      expect(seatOf(state, 1).reserved).toBe(false);
    });

    it('a reservation on ANOTHER casino day does not reserve the seat today', async () => {
      const t = await createTable(casinoA);
      await createReservation(
        t.seats[0].id,
        ReservationStatus.CONFIRMED,
        new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
      );
      expect(seatOf(await getTable('other', t.id), 1).reserved).toBe(false);
    });

    it('a SEATED reservation: the seat is OCCUPIED, not reserved', async () => {
      const t = await createTable(casinoA);
      await prisma.seat.update({
        where: { id: t.seats[0].id },
        data: { status: 'OCCUPIED' },
      });
      await createReservation(t.seats[0].id, ReservationStatus.SEATED);
      expect(seatOf(await getTable('other', t.id), 1)).toMatchObject({
        status: 'OCCUPIED',
        reserved: false,
      });
    });

    it('a refused booking (seat already reserved, 409) sends nothing', async () => {
      const t = await createTable(casinoA);
      const seat = t.seats[0];
      await createReservation(
        seat.id,
        ReservationStatus.CONFIRMED,
        todayArrival(),
      );
      const watcher = await watchTable('other', casinoA, t.id);
      const rec = record(watcher);

      await http('other')
        .post('/reservations', {
          seatId: seat.id,
          arrivalAt: todayArrival().toISOString(),
        })
        .expect(409);

      expect(await rec.done()).toEqual([]);
    });
  });

  // ================================================================ TSK-101 lobby
  describe('live lobby (TSK-101)', () => {
    const LOBBY = 'lobby';
    const seatOf = (state: TableMsg, n: number) =>
      state.seats.find((s) => s.seatNumber === n)!;
    const lobbyTable = (s: ClientSocket) => next<TableMsg>(s, 'lobby:table');

    it('every authenticated socket is in the lobby room on connect, with no join', async () => {
      const player = await connectAs('player');
      const staff = await connectAs('floorA');
      const ids = await idsIn(LOBBY);
      expect(ids).toEqual(expect.arrayContaining([player.id, staff.id]));
    });

    it('a player books -> another player in no room gets lobby:table, seat reserved', async () => {
      const t = await createTable(casinoA);
      const idle = await connectAs('other');
      const msg = lobbyTable(idle);
      await http('player')
        .post('/reservations', {
          seatId: t.seats.find((s) => s.seatNumber === 2)!.id,
          arrivalAt: todayArrival().toISOString(),
        })
        .expect(201);
      const [state] = await msg;
      expect(state.id).toBe(t.id);
      expect(seatOf(state, 2)).toMatchObject({
        status: 'FREE',
        reserved: true,
      });
      expect(state.seats.filter((s) => s.reserved)).toHaveLength(1);
    });

    it('the payload is the full table, same as the HTTP GET (tableSchema, strict)', async () => {
      const t = await createTable(casinoA);
      const idle = await connectAs('other');
      const msg = lobbyTable(idle);
      await walkIn(t.id, 1).expect(200);
      const [state, ...extra] = await msg;
      expect(extra).toHaveLength(0);
      expect(() => tableSchema.strict().parse(state)).not.toThrow();
      const got = await http('other')
        .get(`/casinos/${casinoA}/tables/${t.id}`)
        .expect(200);
      expect(state).toStrictEqual(got.body);
    });

    it('the player cancels -> lobby:table with the seat no longer reserved', async () => {
      const t = await createTable(casinoA);
      const resa = await createReservation(
        t.seats[0].id,
        ReservationStatus.CONFIRMED,
        todayArrival(),
      );
      const idle = await connectAs('other');
      const msg = lobbyTable(idle);
      await http('player').delete(`/reservations/${resa}`).expect(200);
      const [state] = await msg;
      expect(state.id).toBe(t.id);
      expect(seatOf(state, 1).reserved).toBe(false);
    });

    it('unpaid in time (payment cron) -> lobby:table with the seat no longer reserved', async () => {
      const t = await createTable(casinoA);
      await createReservation(
        t.seats[0].id,
        ReservationStatus.PENDING_PAYMENT,
        todayArrival(),
        new Date(Date.now() - 20 * 60 * 1000),
      );
      const idle = await connectAs('other');
      const msg = lobbyTable(idle);
      await reservations.expirePendingPayments();
      const [state] = await msg;
      expect(state.id).toBe(t.id);
      expect(seatOf(state, 1).reserved).toBe(false);
    });

    it('the floor marks a seat occupied, then free -> lobby:table each time', async () => {
      const t = await createTable(casinoA);
      const idle = await connectAs('other');

      const occupied = lobbyTable(idle);
      await walkIn(t.id, 3).expect(200);
      expect(seatOf((await occupied)[0], 3).status).toBe('OCCUPIED');

      const freed = lobbyTable(idle);
      await walkIn(t.id, 3, 'FREE').expect(200);
      expect(seatOf((await freed)[0], 3).status).toBe('FREE');
    });

    it('the floor pauses the table, then reopens it -> lobby:table with each status', async () => {
      const t = await createTable(casinoA);
      const idle = await connectAs('other');
      const setStatus = (status: string) =>
        http('floorA')
          .patch(`/casinos/${casinoA}/tables/${t.id}/state`, { status })
          .expect(200);

      const paused = lobbyTable(idle);
      await setStatus('PAUSED');
      const [p] = await paused;
      expect(p).toMatchObject({ id: t.id, status: 'PAUSED' });

      const reopened = lobbyTable(idle);
      await setStatus('OPEN');
      const [o] = await reopened;
      expect(o).toMatchObject({ id: t.id, status: 'OPEN' });
    });

    it('DELETE -> exactly one lobby:table-removed { tableId }, no lobby:table', async () => {
      const t = await createTable(casinoA);
      const idle = await connectAs('other');
      const rec = record(idle, 800, { lobby: true });
      await http('ownerA')
        .delete(`/casinos/${casinoA}/tables/${t.id}`)
        .expect(204);
      expect(await rec.done()).toStrictEqual([
        { event: 'lobby:table-removed', args: [{ tableId: t.id }] },
      ]);
    });

    it('everyone hears it: other users, the staff of THIS casino and of ANOTHER one', async () => {
      const t = await createTable(casinoA);
      const sockets = [
        await connectAs('player'),
        await connectAs('other'),
        await watchStaff('floorA', casinoA),
        await watchStaff('floorB', casinoB),
      ];
      const msgs = Promise.all(sockets.map(lobbyTable));
      await walkIn(t.id, 1).expect(200);
      for (const [state] of await msgs) expect(state.id).toBe(t.id);
    });

    // "No extra table:state": the table, floor and staff pages behave as before.
    it('a socket in NO room gets lobby:table only, never table:state', async () => {
      const t = await createTable(casinoA);
      const idle = await connectAs('other');
      const rec = record(idle, 800, { lobby: true });
      await walkIn(t.id, 1).expect(200);
      expect((await rec.done()).map((g) => g.event)).toEqual(['lobby:table']);
    });

    it('a table watcher gets ONE table:state and ONE lobby:table (two separate events)', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const rec = record(watcher, 800, { lobby: true });
      await walkIn(t.id, 1).expect(200);
      expect((await rec.done()).map((g) => g.event).sort()).toEqual([
        'lobby:table',
        'table:state',
      ]);
    });

    it('a staff socket gets ONE table:state and ONE lobby:table (two separate events)', async () => {
      const t = await createTable(casinoA);
      const staff = await watchStaff('floorA', casinoA);
      const rec = record(staff, 800, { lobby: true });
      await walkIn(t.id, 1).expect(200);
      expect((await rec.done()).map((g) => g.event).sort()).toEqual([
        'lobby:table',
        'table:state',
      ]);
    });

    it('a refused change (walk-in on a PAUSED table, 409) sends no lobby:table', async () => {
      const t = await createTable(casinoA);
      await prisma.pokerTable.update({
        where: { id: t.id },
        data: { status: 'PAUSED' },
      });
      const idle = await connectAs('other');
      const rec = record(idle, SILENCE_MS, { lobby: true });
      await walkIn(t.id, 1).expect(409);
      expect(await rec.done()).toEqual([]);
    });

    it('26 tables change -> one lobby:table each, no join, no error on the socket', async () => {
      const many = [];
      for (let i = 0; i < 26; i++) many.push(await createTable(casinoA, 2));
      const idle = await connectAs('other');
      const errors: unknown[] = [];
      idle.on('exception', (e: unknown) => errors.push(e));
      const rec = record(idle, 1500, { lobby: true });
      for (const t of many) await walkIn(t.id, 1).expect(200);
      const got = await rec.done();
      const ids = got
        .filter((g) => g.event === 'lobby:table')
        .map((g) => (g.args[0] as TableMsg).id);
      expect(ids.sort()).toEqual(many.map((t) => t.id).sort());
      expect(errors).toEqual([]);
      expect(idle.connected).toBe(true);
    });
  });

  // ========================================================= casino:day-reset
  describe('5 a.m. close (E6)', () => {
    it('every connected socket gets casino:day-reset with no payload, even in no room', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const staffB = await watchStaff('floorB', casinoB);
      const idle = await connectAs('other');
      const msgs = [watcher, staffB, idle].map((s) =>
        next(s, 'casino:day-reset'),
      );
      await reservations.closeCasinoDay();
      for (const args of await Promise.all(msgs)) expect(args).toEqual([]);
    });

    it('it is ONE event per socket, not one per table or per casino', async () => {
      await createTable(casinoA);
      await createTable(casinoB);
      const idle = await connectAs('other');
      const rec = record(idle, 800);
      await reservations.closeCasinoDay();
      const got = await rec.done();
      expect(got.filter((g) => g.event === 'casino:day-reset')).toHaveLength(1);
      expect(got.filter((g) => g.event !== 'casino:day-reset')).toEqual([]);
    });
  });

  // =================================================== failures stay on our side
  describe('a broken socket layer never breaks HTTP (E8)', () => {
    it('emit throws -> the HTTP change still succeeds and is committed', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const t = await createTable(casinoA);
      jest.spyOn(gateway.server, 'to').mockImplementation(() => {
        throw new Error('adapter down');
      });
      await walkIn(t.id, 1).expect(200);
      await sleep(200);
      const seat = await prisma.seat.findFirst({
        where: { tableId: t.id, seatNumber: 1 },
      });
      expect(seat?.status).toBe('OCCUPIED');
    });

    it('the process survives it: the next change is delivered normally', async () => {
      const t = await createTable(casinoA);
      const watcher = await watchTable('player', casinoA, t.id);
      const msg = next(watcher, 'table:state');
      await walkIn(t.id, 2).expect(200);
      await expect(msg).resolves.toBeDefined();
    });
  });
  // ============================================================ issue 6: snapshot
  describe('table:join snapshot (issue 6)', () => {
    const joinAck = (s: ClientSocket, casinoId: string, tableId: string) =>
      ask(s, 'table:join', { casinoId, tableId });

    it('ack is exactly { ok, snapshot }, snapshot === the HTTP GET at that moment', async () => {
      const t = await createTable(casinoA);
      await walkIn(t.id, 2).expect(200);
      const s = await connectAs('player');
      const ack = await joinAck(s, casinoA, t.id);
      expect(Object.keys(ack).sort()).toEqual(['ok', 'snapshot']);
      const got = await http('player')
        .get(`/casinos/${casinoA}/tables/${t.id}`)
        .expect(200);
      expect(ack.snapshot).toStrictEqual(got.body);
    });

    it('snapshot has exactly the contract keys (same as table:state)', async () => {
      const t = await createTable(casinoA);
      const s = await connectAs('player');
      const ack = await joinAck(s, casinoA, t.id);
      expect(Object.keys(ack.snapshot as object).sort()).toEqual(
        Object.keys(tableSchema.shape).sort(),
      );
      expect(() => tableSchema.strict().parse(ack.snapshot)).not.toThrow();
    });

    it('snapshot and the next table:state have the same shape', async () => {
      const t = await createTable(casinoA);
      const s = await connectAs('player');
      const ack = await joinAck(s, casinoA, t.id);
      const msg = next<TableMsg>(s, 'table:state');
      await walkIn(t.id, 1).expect(200);
      const [state] = await msg;
      expect(Object.keys(state).sort()).toEqual(
        Object.keys(ack.snapshot as object).sort(),
      );
    });

    it('missed while disconnected -> reconnect + rejoin -> the snapshot has the change', async () => {
      const t = await createTable(casinoA);
      const first = await watchTable('player', casinoA, t.id);
      first.disconnect();
      await sleep(50);
      await walkIn(t.id, 4).expect(200);
      await http('floorA')
        .patch(`/casinos/${casinoA}/tables/${t.id}/state`, {
          moneyOnTable: 321,
        })
        .expect(200);
      const again = await connectAs('player');
      const ack = await joinAck(again, casinoA, t.id);
      expect(ack.ok).toBe(true);
      expect(ack.snapshot?.moneyOnTable).toBe(321);
      expect(ack.snapshot?.seats.find((x) => x.seatNumber === 4)?.status).toBe(
        'OCCUPIED',
      );
    });

    it('a change right after the ack is delivered as table:state (nothing lost)', async () => {
      const t = await createTable(casinoA);
      const s = await connectAs('player');
      const msg = next<TableMsg>(s, 'table:state');
      await joinAck(s, casinoA, t.id);
      await walkIn(t.id, 3).expect(200);
      const [state] = await msg;
      expect(state.seats.find((x) => x.seatNumber === 3)?.status).toBe(
        'OCCUPIED',
      );
    });

    it.each<[string, () => Promise<[string, string]>]>([
      [
        'missing table',
        async () => [casinoA, '99999999-9999-4999-8999-999999999999'],
      ],
      [
        'table of another casino',
        async () => [casinoB, (await createTable(casinoA)).id],
      ],
      [
        'deleted table',
        async () => {
          const t = await createTable(casinoA);
          await prisma.pokerTable.update({
            where: { id: t.id },
            data: { deletedAt: new Date() },
          });
          return [casinoA, t.id];
        },
      ],
    ])(
      'refused (%s) -> exactly NOT_FOUND, no snapshot, not in the room',
      async (_l, make) => {
        const [casinoId, tableId] = await make();
        const s = await connectAs('player');
        await expect(joinAck(s, casinoId, tableId)).resolves.toStrictEqual({
          ok: false,
          code: 'NOT_FOUND',
        });
        expect(await idsIn(tableRoom(tableId))).not.toContain(s.id);
      },
    );

    it('staff:join is unchanged: exactly { ok: true }, no snapshot', async () => {
      const s = await connectAs('floorA');
      await expect(
        ask(s, 'staff:join', { casinoId: casinoA }),
      ).resolves.toStrictEqual({ ok: true });
    });

    it('DB down during the join -> exactly INTERNAL, not in the room', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const t = await createTable(casinoA);
      const s = await connectAs('player');
      jest
        .spyOn(tables, 'findById')
        .mockRejectedValueOnce(new Error('connection refused'));
      await expect(joinAck(s, casinoA, t.id)).resolves.toStrictEqual({
        ok: false,
        code: 'INTERNAL',
      });
      expect(await idsIn(tableRoom(t.id))).not.toContain(s.id);
    });

    it('a row that breaks the contract -> INTERNAL, not in the room', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const t = await createTable(casinoA);
      const s = await connectAs('player');
      const real = await tables.findById(casinoA, t.id);
      jest
        .spyOn(tables, 'findById')
        .mockResolvedValueOnce({ ...real, status: 'BROKEN' } as never);
      await expect(joinAck(s, casinoA, t.id)).resolves.toStrictEqual({
        ok: false,
        code: 'INTERNAL',
      });
      expect(await idsIn(tableRoom(t.id))).not.toContain(s.id);
    });

    it('already watching, then a failing rejoin -> OUT of the room, hears nothing more', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const t = await createTable(casinoA);
      const s = await watchTable('player', casinoA, t.id);
      jest
        .spyOn(tables, 'findById')
        .mockRejectedValueOnce(new Error('connection refused'));
      await expect(joinAck(s, casinoA, t.id)).resolves.toStrictEqual({
        ok: false,
        code: 'INTERNAL',
      });
      expect(await idsIn(tableRoom(t.id))).not.toContain(s.id);
      const rec = record(s);
      await walkIn(t.id, 1).expect(200);
      expect(await rec.done()).toEqual([]);
    });

    it('a refused join does not cost the socket its OTHER rooms', async () => {
      const t = await createTable(casinoA);
      const s = await watchTable('player', casinoA, t.id);
      await expect(
        joinAck(s, casinoA, '99999999-9999-4999-8999-999999999999'),
      ).resolves.toMatchObject({ ok: false });
      expect(await idsIn(tableRoom(t.id))).toContain(s.id);
    });
  });
});
