import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
} from '@jest/globals';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { io, Socket as ClientSocket } from 'socket.io-client';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { COOKIE_NAME } from '../src/auth/utils/cookie';
import { WebsocketsGateway } from '../src/websockets/websockets.gateway';
import { casinoStaffRoom, tableRoom } from '../src/websockets/utils/rooms';
import { CasinoRole } from '../src/generated/prisma/client';

/*
 * WebSocket throttling, end to end. Written from the plan BEFORE the
 * implementation: black box only (acks, rooms, connection state).
 *
 * Rules under test:
 *  - table:join and staff:join: 20 per 10 s, per USER (all his tabs together) and
 *    per event (each join has its own counter);
 *  - over the limit: exactly { ok: false, code: 'RATE_LIMITED' }; the join is NOT
 *    done; the socket stays connected and keeps its rooms;
 *  - leaves and ping are never limited;
 *  - an invalid payload counts too (guards run before validation);
 *  - after the window, joins work again;
 *  - another user is not affected, HTTP is not affected;
 *  - THROTTLE_DISABLED=true turns it off, like for HTTP.
 *
 * Throttling is OFF for every e2e file (setup-env.ts). This file turns it ON
 * after its own setup (registering many users would hit the HTTP limits) and
 * turns it OFF again at the end. Counters live in memory for the whole file,
 * so every test uses its own users.
 *
 * Run: docker compose run --build --rm backend npm run test:e2e -- websockets.throttling
 */

const PASSWORD = 'Correct-Horse-9-Battery!';
const N_USERS = 20;
const LIMIT = 20;
const WINDOW_MS = 10_000;
const TAG = 'ws-thr-e2e';
const ACK_MS = 3000;
const EVENT_MS = 2000;

type Ack = { ok: boolean; code?: string; snapshot?: unknown };
const RATE_LIMITED = { ok: false, code: 'RATE_LIMITED' };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const email = (i: number) => `ws.thr.u${i}@example.com`;

describe('WebSocket throttling (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let gateway: WebsocketsGateway;
  let url: string;
  let ORIGIN: string;
  const opened: ClientSocket[] = [];
  const users: { id: string; token: string }[] = [];
  let nextUser = 0;

  let casinoA: string;
  let tableA: string;
  let tableB: string;

  // A user nobody else has used in this file: fresh counters.
  const freshUser = () => {
    expect(nextUser).toBeLessThan(N_USERS);
    return users[nextUser++];
  };

  const cookieValue = (setCookie: string[] | string | undefined) => {
    const list = Array.isArray(setCookie) ? setCookie : [setCookie ?? ''];
    const line = list.find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(line).toBeDefined();
    return (line as string).split(';')[0].slice(COOKIE_NAME.length + 1);
  };

  const connect = (token: string) =>
    new Promise<ClientSocket>((resolve, reject) => {
      const socket = io(url, {
        transports: ['websocket'],
        extraHeaders: { origin: ORIGIN, cookie: `${COOKIE_NAME}=${token}` },
        reconnection: false,
        forceNew: true,
        timeout: 4000,
      });
      opened.push(socket);
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
    });

  const ask = (s: ClientSocket, event: string, payload: unknown) =>
    s.timeout(ACK_MS).emitWithAck(event, payload) as Promise<Ack>;
  const tableJoin = (s: ClientSocket, tableId = tableA) =>
    ask(s, 'table:join', { casinoId: casinoA, tableId });
  const staffJoin = (s: ClientSocket) =>
    ask(s, 'staff:join', { casinoId: casinoA });

  // n joins one after the other (sequential: counters must not depend on timing).
  const joins = async (n: number, join: () => Promise<Ack>) => {
    const acks: Ack[] = [];
    for (let i = 0; i < n; i++) acks.push(await join());
    return acks;
  };

  const idsIn = async (room: string) =>
    (await gateway.server.in(room).fetchSockets()).map((s) => s.id);

  // Sends n pings and waits for the n pongs: an unthrottled round trip that also
  // proves earlier fire-and-forget events were processed (one socket's events are
  // handled in order).
  const pings = (s: ClientSocket, n: number) =>
    new Promise<void>((resolve, reject) => {
      let got = 0;
      const timer = setTimeout(() => {
        s.off('pong', onPong);
        reject(new Error(`${got}/${n} pongs within ${EVENT_MS} ms`));
      }, EVENT_MS);
      const onPong = () => {
        got += 1;
        if (got === n) {
          clearTimeout(timer);
          s.off('pong', onPong);
          resolve();
        }
      };
      s.on('pong', onPong);
      for (let i = 0; i < n; i++) s.emit('ping', 'x');
    });

  // ---------------------------------------------------------------- fixtures
  const cleanFixtures = async () => {
    const inTag = { casino: { name: { startsWith: TAG } } };
    await prisma.seat.deleteMany({ where: { table: inTag } });
    await prisma.membership.deleteMany({ where: inTag });
    await prisma.pokerTable.deleteMany({ where: inTag });
    await prisma.casino.deleteMany({ where: { name: { startsWith: TAG } } });
  };
  const cleanUsers = () =>
    prisma.user.deleteMany({
      where: { email: { startsWith: 'ws.thr.u', endsWith: '@example.com' } },
    });

  const createTable = async (name: string) =>
    (
      await prisma.pokerTable.create({
        data: {
          casinoId: casinoA,
          name: `${TAG} ${name}`,
          variant: 'TEXAS_HOLDEM',
          smallBlind: 1,
          bigBlind: 2,
          maxSeats: 2,
          seats: {
            createMany: { data: [{ seatNumber: 1 }, { seatNumber: 2 }] },
          },
        },
      })
    ).id;

  beforeAll(async () => {
    process.env.THROTTLE_DISABLED = 'true'; // setup: many registrations and logins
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
    expect(process.env.FRONTEND_URL).toBeTruthy();
    ORIGIN = process.env.FRONTEND_URL as string;

    await cleanFixtures();
    await cleanUsers();
    casinoA = (
      await prisma.casino.create({
        data: {
          name: `${TAG} A`,
          city: 'Lausanne',
          address: `${TAG} A street`,
        },
      })
    ).id;
    tableA = await createTable('table A');
    tableB = await createTable('table B');

    for (let i = 0; i < N_USERS; i++) {
      await request(app.getHttpServer())
        .post('/api/auth/register')
        .send({
          firstName: 'Ws',
          lastName: 'Thr',
          pseudo: `wsthru${i}`,
          email: email(i),
          password: PASSWORD,
          birthDate: '1990-01-01',
        })
        .expect(201);
      const res = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email: email(i), password: PASSWORD })
        .expect(200);
      users.push({
        id: (res.body as { id: string }).id,
        token: cookieValue(res.headers['set-cookie']),
      });
    }
    // every user is staff of A, so staff:join succeeds until the limit
    await prisma.membership.createMany({
      data: users.map((u) => ({
        userId: u.id,
        casinoId: casinoA,
        role: CasinoRole.FLOOR,
      })),
    });

    process.env.THROTTLE_DISABLED = 'false'; // from here on, throttling is ON
  }, 60_000);

  afterEach(async () => {
    for (const s of opened.splice(0)) s.disconnect();
    await sleep(50);
  });

  afterAll(async () => {
    process.env.THROTTLE_DISABLED = 'true';
    await cleanFixtures();
    await cleanUsers();
    await app.close();
  });

  // ================================================================ the limit
  describe('table:join', () => {
    it(`${LIMIT} joins in a row are answered normally, the next one is exactly RATE_LIMITED`, async () => {
      const s = await connect(freshUser().token);
      const acks = await joins(LIMIT, () => tableJoin(s));
      for (const ack of acks) expect(ack).toMatchObject({ ok: true });
      await expect(tableJoin(s)).resolves.toStrictEqual(RATE_LIMITED);
    });

    it('a limited join is NOT done: the socket is not added to that room', async () => {
      const s = await connect(freshUser().token);
      await joins(LIMIT, () => tableJoin(s, tableA));
      await expect(tableJoin(s, tableB)).resolves.toStrictEqual(RATE_LIMITED);
      expect(await idsIn(tableRoom(tableB))).not.toContain(s.id);
    });

    it('a limited socket stays connected and keeps the rooms it had', async () => {
      const s = await connect(freshUser().token);
      await joins(LIMIT, () => tableJoin(s, tableA));
      await tableJoin(s, tableB);
      await sleep(100);
      expect(s.connected).toBe(true);
      expect(await idsIn(tableRoom(tableA))).toContain(s.id);
    });

    it('stays limited while the window lasts (not just one refusal)', async () => {
      const s = await connect(freshUser().token);
      await joins(LIMIT, () => tableJoin(s));
      const after = await joins(5, () => tableJoin(s));
      for (const ack of after) expect(ack).toStrictEqual(RATE_LIMITED);
    });

    it('an invalid payload counts too, and over the limit it is RATE_LIMITED, not INVALID', async () => {
      const s = await connect(freshUser().token);
      const bad = () => ask(s, 'table:join', { casinoId: 'x', tableId: 'y' });
      const acks = await joins(LIMIT, bad);
      for (const ack of acks)
        expect(ack).toStrictEqual({ ok: false, code: 'INVALID' });
      await expect(bad()).resolves.toStrictEqual(RATE_LIMITED);
      await expect(tableJoin(s)).resolves.toStrictEqual(RATE_LIMITED);
    });

    it('refused joins (NOT_FOUND) count too', async () => {
      const s = await connect(freshUser().token);
      const missing = () =>
        ask(s, 'table:join', {
          casinoId: casinoA,
          tableId: '99999999-9999-4999-8999-999999999999',
        });
      await joins(LIMIT, missing);
      await expect(missing()).resolves.toStrictEqual(RATE_LIMITED);
    });
  });

  // ================================================================ per user
  describe('the counter is per USER', () => {
    it('a second tab of the same user is limited too (tabs share the counter)', async () => {
      const u = freshUser();
      const tab1 = await connect(u.token);
      const tab2 = await connect(u.token);
      await joins(LIMIT, () => tableJoin(tab1));
      await expect(tableJoin(tab2)).resolves.toStrictEqual(RATE_LIMITED);
    });

    it('reconnecting does not reset the counter', async () => {
      const u = freshUser();
      const first = await connect(u.token);
      await joins(LIMIT, () => tableJoin(first));
      first.disconnect();
      const again = await connect(u.token);
      await expect(tableJoin(again)).resolves.toStrictEqual(RATE_LIMITED);
    });

    it('another user is not affected', async () => {
      const hammer = await connect(freshUser().token);
      const other = await connect(freshUser().token);
      await joins(LIMIT + 3, () => tableJoin(hammer));
      await expect(tableJoin(other)).resolves.toMatchObject({ ok: true });
    });
  });

  // ================================================================ per event
  describe('each join has its own counter', () => {
    it('hitting the table:join limit does not block staff:join, and the reverse', async () => {
      const a = await connect(freshUser().token);
      await joins(LIMIT, () => tableJoin(a));
      await expect(tableJoin(a)).resolves.toStrictEqual(RATE_LIMITED);
      await expect(staffJoin(a)).resolves.toStrictEqual({ ok: true });

      const b = await connect(freshUser().token);
      const acks = await joins(LIMIT, () => staffJoin(b));
      for (const ack of acks) expect(ack).toStrictEqual({ ok: true });
      await expect(staffJoin(b)).resolves.toStrictEqual(RATE_LIMITED);
      expect(await idsIn(casinoStaffRoom(casinoA))).toContain(b.id);
      await expect(tableJoin(b)).resolves.toMatchObject({ ok: true });
    });
  });

  // ================================================================ not limited
  describe('what is never limited', () => {
    it('leaves and ping keep working past the join limit', async () => {
      const s = await connect(freshUser().token);
      await joins(LIMIT, () => tableJoin(s, tableA));
      await expect(tableJoin(s, tableB)).resolves.toStrictEqual(RATE_LIMITED);
      for (let i = 0; i < 50; i++) s.emit('staff:leave', { casinoId: casinoA });
      s.emit('table:leave', { tableId: tableA });
      await pings(s, 50); // 50 pings, all answered: ping is not limited
      expect(await idsIn(tableRoom(tableA))).not.toContain(s.id);
    });

    it('HTTP is not affected: a WS-limited user still gets his profile', async () => {
      const u = freshUser();
      const s = await connect(u.token);
      await joins(LIMIT + 1, () => tableJoin(s));
      await request(app.getHttpServer())
        .get('/api/users/me')
        .set('Cookie', `${COOKIE_NAME}=${u.token}`)
        .expect(200);
    });
  });

  // ================================================================ switch + window
  it('THROTTLE_DISABLED=true turns it off', async () => {
    process.env.THROTTLE_DISABLED = 'true';
    try {
      const s = await connect(freshUser().token);
      const acks = await joins(LIMIT + 10, () => tableJoin(s));
      for (const ack of acks) expect(ack).toMatchObject({ ok: true });
    } finally {
      process.env.THROTTLE_DISABLED = 'false';
    }
  });

  it(
    'after the window, joins work again',
    async () => {
      const s = await connect(freshUser().token);
      await joins(LIMIT, () => tableJoin(s));
      await expect(tableJoin(s)).resolves.toStrictEqual(RATE_LIMITED);
      await sleep(WINDOW_MS + 500);
      await expect(tableJoin(s)).resolves.toMatchObject({ ok: true });
    },
    WINDOW_MS + 20_000,
  );
});
