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
import { io, Socket as ClientSocket } from 'socket.io-client';
import type { Server } from 'socket.io';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { COOKIE_NAME } from '../src/auth/utils/cookie';
import { WebsocketsGateway } from '../src/websockets/websockets.gateway';
import {
  casinoStaffRoom,
  tableRoom,
  userRoom,
} from '../src/websockets/utils/rooms';
import { CasinoRole, Role } from '../src/generated/prisma/client';

/*
 * Issue 3, steps 5-7, end to end: `staff:join`, `staff:leave`, `table:leave`.
 * Real AppModule (global pipes + interceptors), real sockets, real DB.
 *
 * Rules under test:
 *  - staff room: FLOOR/OWNER members of THAT casino, and global ADMINs (D4);
 *    everyone else gets the same NOT_FOUND, whatever the reason (D6);
 *  - the staff room is private: what is sent there reaches its staff only;
 *  - leaves: no ack, no DB check, harmless when not in the room, and a crafted
 *    id can never remove a socket from another kind of room.
 *
 * Fixtures are created here (see websockets.rooms.e2e-spec.ts for why not the seed).
 * Run: docker compose run --build --rm backend npm run test:e2e -- websockets
 */

const PASSWORD = 'Correct-Horse-9-Battery!';
const USERS = {
  ownerA: { email: 'ws.staff.ownera@example.com', pseudo: 'wsstaffownera' },
  floorA: { email: 'ws.staff.floora@example.com', pseudo: 'wsstafffloora' },
  floorB: { email: 'ws.staff.floorb@example.com', pseudo: 'wsstafffloorb' },
  floorGone: { email: 'ws.staff.floorg@example.com', pseudo: 'wsstafffloorg' },
  player: { email: 'ws.staff.player@example.com', pseudo: 'wsstaffplayer' },
  admin: { email: 'ws.staff.admin@example.com', pseudo: 'wsstaffadmin' },
} as const;
type UserKey = keyof typeof USERS;
const EMAILS = Object.values(USERS).map((u) => u.email);
const TAG = 'ws-staff-e2e';
const MISSING = '99999999-9999-4999-8999-999999999999';
const ACK_MS = 3000;

type Ack = { ok: boolean; code?: string };
const OK: Ack = { ok: true };
const NOT_FOUND: Ack = { ok: false, code: 'NOT_FOUND' };
const INVALID: Ack = { ok: false, code: 'INVALID' };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('WebSocket rooms: staff room and leaves (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let gateway: WebsocketsGateway;
  let url: string;
  let ORIGIN: string;
  const opened: ClientSocket[] = [];
  const logged = {} as Record<UserKey, { id: string; token: string }>;

  let casinoA: string;
  let casinoB: string;
  let casinoGone: string; // soft-deleted
  let tableA: string; // live table in casinoA

  const untypedServer = (): Server => gateway.server as unknown as Server;

  const cookieValue = (setCookie: string[] | string | undefined) => {
    const list = Array.isArray(setCookie) ? setCookie : [setCookie ?? ''];
    const line = list.find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(line).toBeDefined();
    return (line as string).split(';')[0].slice(COOKIE_NAME.length + 1);
  };

  // Role is set BEFORE login: the session token carries the role.
  const registerAndLogin = async (key: UserKey, role: Role = Role.USER) => {
    const { email, pseudo } = USERS[key];
    await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({
        firstName: 'Ws',
        lastName: 'Staff',
        pseudo,
        email,
        password: PASSWORD,
        birthDate: '1990-01-01',
      })
      .expect(201);
    if (role !== Role.USER)
      await prisma.user.update({ where: { email }, data: { role } });
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return {
      id: (res.body as { id: string }).id,
      token: cookieValue(res.headers['set-cookie']),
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
  const staffJoin = (s: ClientSocket, casinoId: unknown) =>
    ask(s, 'staff:join', { casinoId });
  const tableJoin = (s: ClientSocket, casinoId: string, tableId: string) =>
    ask(s, 'table:join', { casinoId, tableId });

  const collect = (socket: ClientSocket, event: string, ms: number) =>
    new Promise<unknown[]>((resolve) => {
      const got: unknown[] = [];
      const onEvent = (payload: unknown) => got.push(payload);
      socket.on(event, onEvent);
      setTimeout(() => {
        socket.off(event, onEvent);
        resolve(got);
      }, ms);
    });

  const idsIn = async (room: string) =>
    (await gateway.server.in(room).fetchSockets()).map((s) => s.id);

  // A leave has no ack: wait until the server has processed it, using an acked
  // round trip on the same socket (Socket.IO handles one socket's events in order).
  const flush = (s: ClientSocket) => staffJoin(s, MISSING);

  // ---------------------------------------------------------------- fixtures
  const createCasino = async (suffix: string, deleted = false) =>
    (
      await prisma.casino.create({
        data: {
          name: `${TAG} ${suffix}`,
          city: 'Lausanne',
          address: `${TAG} ${suffix} street`,
          deletedAt: deleted ? new Date() : null,
        },
      })
    ).id;

  const cleanFixtures = async () => {
    const where = { casino: { name: { startsWith: TAG } } };
    await prisma.membership.deleteMany({ where });
    await prisma.pokerTable.deleteMany({ where });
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
    expect(process.env.FRONTEND_URL).toBeTruthy();
    ORIGIN = process.env.FRONTEND_URL as string;

    await cleanFixtures();
    await cleanUsers();
    casinoA = await createCasino('A');
    casinoB = await createCasino('B');
    casinoGone = await createCasino('gone', true);
    tableA = (
      await prisma.pokerTable.create({
        data: {
          casinoId: casinoA,
          name: `${TAG} table A`,
          variant: 'TEXAS_HOLDEM',
          smallBlind: 1,
          bigBlind: 2,
          maxSeats: 6,
        },
      })
    ).id;

    for (const key of Object.keys(USERS) as UserKey[])
      logged[key] = await registerAndLogin(
        key,
        key === 'admin' ? Role.ADMIN : Role.USER,
      );

    await prisma.membership.createMany({
      data: [
        { userId: logged.ownerA.id, casinoId: casinoA, role: CasinoRole.OWNER },
        { userId: logged.floorA.id, casinoId: casinoA, role: CasinoRole.FLOOR },
        { userId: logged.floorB.id, casinoId: casinoB, role: CasinoRole.FLOOR },
        {
          userId: logged.floorGone.id,
          casinoId: casinoGone,
          role: CasinoRole.FLOOR,
        },
      ],
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    for (const s of opened.splice(0)) s.disconnect();
    await sleep(50);
  });

  afterAll(async () => {
    await cleanFixtures();
    await cleanUsers();
    await app.close();
  });

  // ================================================================ staff:join
  describe('staff:join: who gets in', () => {
    it.each<[string, UserKey]>([
      ['OWNER of the casino', 'ownerA'],
      ['FLOOR of the casino', 'floorA'],
      ['global ADMIN, not a member (D4)', 'admin'],
    ])(
      '%s -> exactly { ok: true }, and really in the room',
      async (_l, who) => {
        const s = await connectAs(who);
        await expect(staffJoin(s, casinoA)).resolves.toStrictEqual(OK);
        expect(await idsIn(casinoStaffRoom(casinoA))).toContain(s.id);
      },
    );

    const refusals = (): [string, UserKey, () => string][] => [
      ['plain user, no membership', 'player', () => casinoA],
      ['FLOOR of ANOTHER casino', 'floorB', () => casinoA],
      [
        'FLOOR of a deleted casino, on that casino',
        'floorGone',
        () => casinoGone,
      ],
      ['ADMIN on a deleted casino', 'admin', () => casinoGone],
      ['ADMIN on a casino that never existed', 'admin', () => MISSING],
      ['OWNER of A on a casino that never existed', 'ownerA', () => MISSING],
    ];

    it.each(refusals())(
      '%s -> exactly NOT_FOUND, not in the room',
      async (_l, who, casino) => {
        const s = await connectAs(who);
        await expect(staffJoin(s, casino())).resolves.toStrictEqual(NOT_FOUND);
        expect(await idsIn(casinoStaffRoom(casino()))).not.toContain(s.id);
      },
    );

    it('every refusal ack is byte-identical (no way to tell why)', async () => {
      const seen = new Set<string>();
      for (const [, who, casino] of refusals()) {
        const s = await connectAs(who);
        seen.add(JSON.stringify(await staffJoin(s, casino())));
      }
      expect(seen.size).toBe(1);
    });

    it('a staff member of A cannot hop into B, even after joining A', async () => {
      const s = await connectAs('floorA');
      await expect(staffJoin(s, casinoA)).resolves.toStrictEqual(OK);
      await expect(staffJoin(s, casinoB)).resolves.toStrictEqual(NOT_FOUND);
      expect(await idsIn(casinoStaffRoom(casinoB))).not.toContain(s.id);
    });

    it('joining twice is harmless: ok twice, in the room once', async () => {
      const s = await connectAs('floorA');
      await staffJoin(s, casinoA);
      await expect(staffJoin(s, casinoA)).resolves.toStrictEqual(OK);
      const ids = await idsIn(casinoStaffRoom(casinoA));
      expect(ids.filter((id) => id === s.id)).toHaveLength(1);
    });

    it.each([
      ['casinoId not a UUID', { casinoId: 'abc' }],
      ['a room name as casinoId', { casinoId: 'A:staff' }],
      ['extra userId field', { casinoId: 'A', userId: 'x' }],
      ['extra role field', { casinoId: 'A', role: 'OWNER' }],
      ['empty object', {}],
      ['payload is null', null],
      ['payload is a string', 'A'],
    ])('%s -> exactly INVALID', async (_l, raw) => {
      const fill = (v: unknown) =>
        v === 'A' ? casinoA : v === 'A:staff' ? `${casinoA}:staff` : v;
      const payload =
        raw && typeof raw === 'object'
          ? Object.fromEntries(
              Object.entries(raw).map(([k, v]) => [k, fill(v)]),
            )
          : fill(raw);
      const s = await connectAs('ownerA');
      await expect(ask(s, 'staff:join', payload)).resolves.toStrictEqual(
        INVALID,
      );
      expect(await idsIn(casinoStaffRoom(casinoA))).not.toContain(s.id);
    });

    it('a refusal sends no "exception" event and keeps the socket usable', async () => {
      const s = await connectAs('player');
      const exceptions = collect(s, 'exception', 600);
      await staffJoin(s, casinoA);
      expect(await exceptions).toEqual([]);
      expect(s.connected).toBe(true);
      await expect(tableJoin(s, casinoA, tableA)).resolves.toStrictEqual({
        ok: true,
        snapshot: expect.any(Object),
      });
    });

    it('a refusal is a warn, never an error log', async () => {
      const error = jest.spyOn(Logger.prototype, 'error');
      const s = await connectAs('player');
      await staffJoin(s, casinoA);
      await staffJoin(s, MISSING);
      expect(error).not.toHaveBeenCalled();
    });
  });

  // ================================================================ privacy
  describe('the staff room is private', () => {
    it("an emit to A's staff room reaches A's staff only", async () => {
      const owner = await connectAs('ownerA');
      const floor = await connectAs('floorA');
      const admin = await connectAs('admin');
      const otherStaff = await connectAs('floorB');
      const watcher = await connectAs('player');
      await staffJoin(owner, casinoA);
      await staffJoin(floor, casinoA);
      await staffJoin(admin, casinoA);
      await staffJoin(otherStaff, casinoB);
      await tableJoin(watcher, casinoA, tableA); // public table room of casino A

      const got = {
        owner: collect(owner, 'probe', 500),
        floor: collect(floor, 'probe', 500),
        admin: collect(admin, 'probe', 500),
        otherStaff: collect(otherStaff, 'probe', 500),
        watcher: collect(watcher, 'probe', 500),
      };
      untypedServer().to(casinoStaffRoom(casinoA)).emit('probe', 'money');

      expect(await got.owner).toEqual(['money']);
      expect(await got.floor).toEqual(['money']);
      expect(await got.admin).toEqual(['money']);
      expect(await got.otherStaff).toEqual([]);
      expect(await got.watcher).toEqual([]);
    });

    it('a refused user never receives staff emits', async () => {
      const s = await connectAs('player');
      await staffJoin(s, casinoA);
      const got = collect(s, 'probe', 500);
      untypedServer().to(casinoStaffRoom(casinoA)).emit('probe', 'money');
      expect(await got).toEqual([]);
    });

    it('a staff member who only joined the staff room does not get table emits', async () => {
      const s = await connectAs('floorA');
      await staffJoin(s, casinoA);
      const got = collect(s, 'probe', 500);
      untypedServer().to(tableRoom(tableA)).emit('probe', 'seat');
      expect(await got).toEqual([]);
    });
  });

  // ================================================================ leaves
  describe('table:leave and staff:leave', () => {
    it('leaves never send an ack (fire-and-forget)', async () => {
      const s = await connectAs('ownerA');
      await expect(
        s.timeout(500).emitWithAck('table:leave', { tableId: tableA }),
      ).rejects.toThrow();
      await expect(
        s.timeout(500).emitWithAck('staff:leave', { casinoId: casinoA }),
      ).rejects.toThrow();
    });

    it('table:leave removes the socket from the table room', async () => {
      const s = await connectAs('player');
      await tableJoin(s, casinoA, tableA);
      s.emit('table:leave', { tableId: tableA });
      await flush(s);
      expect(await idsIn(tableRoom(tableA))).not.toContain(s.id);
      const got = collect(s, 'probe', 400);
      untypedServer().to(tableRoom(tableA)).emit('probe', 'seat');
      expect(await got).toEqual([]);
    });

    it('staff:leave removes the socket from the staff room', async () => {
      const s = await connectAs('floorA');
      await staffJoin(s, casinoA);
      s.emit('staff:leave', { casinoId: casinoA });
      await flush(s);
      expect(await idsIn(casinoStaffRoom(casinoA))).not.toContain(s.id);
      const got = collect(s, 'probe', 400);
      untypedServer().to(casinoStaffRoom(casinoA)).emit('probe', 'money');
      expect(await got).toEqual([]);
    });

    it('leaving rooms you are not in is harmless', async () => {
      const s = await connectAs('player');
      s.emit('table:leave', { tableId: tableA });
      s.emit('staff:leave', { casinoId: casinoA });
      s.emit('table:leave', { tableId: MISSING });
      await flush(s);
      expect(s.connected).toBe(true);
      expect(await idsIn(userRoom(logged.player.id))).toContain(s.id);
    });

    it('leaving one kind of room never removes the other', async () => {
      const s = await connectAs('floorA');
      await staffJoin(s, casinoA);
      await tableJoin(s, casinoA, tableA);
      s.emit('table:leave', { tableId: tableA });
      await flush(s);
      expect(await idsIn(casinoStaffRoom(casinoA))).toContain(s.id);

      await tableJoin(s, casinoA, tableA);
      s.emit('staff:leave', { casinoId: casinoA });
      await flush(s);
      expect(await idsIn(tableRoom(tableA))).toContain(s.id);
    });

    it('a crafted id never removes the socket from its user room or other rooms', async () => {
      const s = await connectAs('floorA');
      await staffJoin(s, casinoA);
      await tableJoin(s, casinoA, tableA);
      const me = userRoom(logged.floorA.id);
      for (const crafted of [
        me,
        logged.floorA.id,
        casinoStaffRoom(casinoA),
        `${casinoA}:staff`,
        s.id ?? '',
        '',
      ]) {
        s.emit('table:leave', { tableId: crafted });
        s.emit('staff:leave', { casinoId: crafted });
      }
      await flush(s);
      expect(await idsIn(me)).toContain(s.id);
      expect(await idsIn(casinoStaffRoom(casinoA))).toContain(s.id);
      expect(await idsIn(tableRoom(tableA))).toContain(s.id);
    });

    it('garbage leaves are warnings, never error logs (validated, not a TypeError)', async () => {
      const error = jest.spyOn(Logger.prototype, 'error');
      const s = await connectAs('player');
      for (const payload of [null, 'abc', 42, [], {}, { tableId: 'abc' }])
        s.emit('table:leave', payload);
      for (const payload of [null, 'abc', {}, { casinoId: 'abc' }])
        s.emit('staff:leave', payload);
      await flush(s);
      expect(error).not.toHaveBeenCalled();
      expect(s.connected).toBe(true);
    });

    it('after a leave, joining again works', async () => {
      const s = await connectAs('floorA');
      await staffJoin(s, casinoA);
      s.emit('staff:leave', { casinoId: casinoA });
      await flush(s);
      await expect(staffJoin(s, casinoA)).resolves.toStrictEqual(OK);
      expect(await idsIn(casinoStaffRoom(casinoA))).toContain(s.id);
    });
  });

  // ================================================================ reconnect
  it('rooms are lost on reconnect: staff must join again', async () => {
    const first = await connectAs('ownerA');
    await staffJoin(first, casinoA);
    first.disconnect();
    await sleep(100);
    const second = await connectAs('ownerA');
    const ids = await idsIn(casinoStaffRoom(casinoA));
    expect(ids).not.toContain(first.id);
    expect(ids).not.toContain(second.id);
  });
});
