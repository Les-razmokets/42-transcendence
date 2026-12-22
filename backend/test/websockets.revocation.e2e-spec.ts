import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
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
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { COOKIE_NAME } from '../src/auth/utils/cookie';
import { WebsocketsGateway } from '../src/websockets/websockets.gateway';
import { casinoStaffRoom, tableRoom } from '../src/websockets/utils/rooms';
import { CasinoRole, Role } from '../src/generated/prisma/client';
import { CasinosAccessService } from '../src/casinos/casinos-access.service';

/*
 * Issue 7, end to end. Written from the plan BEFORE the implementation: black box
 * only (HTTP in, what sockets receive / which rooms they are in / whether they
 * are connected out).
 *
 * Rules under test:
 *  - membership.changed: after ANY membership change (add, role change, remove),
 *    the user's access to that casino's staff room is RE-CHECKED from the DB;
 *    only refused sockets get `staff:revoked { casinoId }` and leave the staff
 *    room. They stay connected and keep every other room.
 *  - a global ADMIN who loses his membership keeps the staff room (re-check passes);
 *  - an ADMIN demoted through PATCH /api/admin/users/:id is re-checked in every
 *    staff room he is in, and only loses those he has no membership for;
 *  - nobody else is affected (other members, other casinos, other users);
 *  - refused HTTP changes (403, 404) change nothing;
 *  - a broken socket layer never turns a committed HTTP change into an error;
 *  - logout ends the sockets of THAT session only (this browser): other devices
 *    of the same user stay, even when both logged in within the same second;
 *    logout without a valid cookie still succeeds and ends nothing.
 *
 * Run: docker compose run --build --rm backend npm run test:e2e -- websockets
 */

const PASSWORD = 'Correct-Horse-9-Battery!';
const USERS = {
  ownerA: { email: 'ws.rev.ownera@example.com', pseudo: 'wsrevownera' },
  floorA: { email: 'ws.rev.floora@example.com', pseudo: 'wsrevfloora' },
  floorA2: { email: 'ws.rev.floora2@example.com', pseudo: 'wsrevfloora2' },
  floorAB: { email: 'ws.rev.floorab@example.com', pseudo: 'wsrevfloorab' },
  floorB: { email: 'ws.rev.floorb@example.com', pseudo: 'wsrevfloorb' },
  adminA: { email: 'ws.rev.admina@example.com', pseudo: 'wsrevadmina' },
  player: { email: 'ws.rev.player@example.com', pseudo: 'wsrevplayer' },
  boss: { email: 'ws.rev.boss@example.com', pseudo: 'wsrevboss' },
} as const;
type UserKey = keyof typeof USERS;
const EMAILS = Object.values(USERS).map((u) => u.email);
const TAG = 'ws-rev-e2e';
const ACK_MS = 3000;
const EVENT_MS = 2000;
const SILENCE_MS = 500;

type Ack = { ok: boolean; code?: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('WebSocket revocation (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let gateway: WebsocketsGateway;
  let url: string;
  let ORIGIN: string;
  const opened: ClientSocket[] = [];
  const ids = {} as Record<UserKey, string>;
  // One login per user done in beforeAll; tests that need several sessions log in again.
  const tokens = {} as Record<UserKey, string>;

  let casinoA: string;
  let casinoB: string;
  let tableA: string;

  const cookieValue = (setCookie: string[] | string | undefined) => {
    const list = Array.isArray(setCookie) ? setCookie : [setCookie ?? ''];
    const line = list.find((c) => c.startsWith(`${COOKIE_NAME}=`));
    expect(line).toBeDefined();
    return (line as string).split(';')[0].slice(COOKIE_NAME.length + 1);
  };

  const register = async (key: UserKey, role: Role) => {
    const { email, pseudo } = USERS[key];
    await request(app.getHttpServer())
      .post('/api/auth/register')
      .send({
        firstName: 'Ws',
        lastName: 'Rev',
        pseudo,
        email,
        password: PASSWORD,
        birthDate: '1990-01-01',
      })
      .expect(201);
    if (role !== Role.USER)
      await prisma.user.update({ where: { email }, data: { role } });
  };

  // A new session (a new "device"): returns its cookie token.
  const login = async (key: UserKey) => {
    const res = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ email: USERS[key].email, password: PASSWORD })
      .expect(200);
    ids[key] = (res.body as { id: string }).id;
    return cookieValue(res.headers['set-cookie']);
  };

  const withCookie = (token: string) => `${COOKIE_NAME}=${token}`;
  const as = (key: UserKey) => withCookie(tokens[key]);

  const connect = (token: string) =>
    new Promise<ClientSocket>((resolve, reject) => {
      const socket = io(url, {
        transports: ['websocket'],
        extraHeaders: { origin: ORIGIN, cookie: withCookie(token) },
        reconnection: false,
        forceNew: true,
        timeout: 4000,
      });
      opened.push(socket);
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
    });
  const connectAs = (key: UserKey) => connect(tokens[key]);

  const ask = (s: ClientSocket, event: string, payload: unknown) =>
    s.timeout(ACK_MS).emitWithAck(event, payload) as Promise<Ack>;

  const joinStaff = async (s: ClientSocket, casinoId: string) => {
    await expect(ask(s, 'staff:join', { casinoId })).resolves.toStrictEqual({
      ok: true,
    });
  };
  const joinTable = async (
    s: ClientSocket,
    casinoId: string,
    tableId: string,
  ) => {
    await expect(
      ask(s, 'table:join', { casinoId, tableId }),
    ).resolves.toMatchObject({ ok: true });
  };

  const idsIn = async (room: string) =>
    (await gateway.server.in(room).fetchSockets()).map((s) => s.id);

  const next = (s: ClientSocket, event: string) =>
    new Promise<unknown[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        s.off(event, on);
        reject(new Error(`no "${event}" within ${EVENT_MS} ms`));
      }, EVENT_MS);
      const on = (...args: unknown[]) => {
        clearTimeout(timer);
        s.off(event, on);
        resolve(args);
      };
      s.on(event, on);
    });

  const record = (s: ClientSocket, ms = SILENCE_MS) => {
    const got: { event: string; args: unknown[] }[] = [];
    // TSK-101: every socket is in the lobby room and gets `lobby:*` on every
    // table change. Not what these tests are about (staff room), so ignored.
    const on = (event: string, ...args: unknown[]) => {
      if (event.startsWith('lobby:')) return;
      got.push({ event, args });
    };
    s.onAny(on);
    return {
      done: async () => {
        await sleep(ms);
        s.offAny(on);
        return got;
      },
    };
  };

  const disconnected = (s: ClientSocket) =>
    new Promise<string>((resolve, reject) => {
      if (!s.connected) return resolve('already');
      const timer = setTimeout(
        () => reject(new Error(`still connected after ${EVENT_MS} ms`)),
        EVENT_MS,
      );
      s.once('disconnect', (reason) => {
        clearTimeout(timer);
        resolve(reason);
      });
    });

  // A table change in casino A: proves who still hears the staff room.
  const touchTableA = () =>
    request(app.getHttpServer())
      .patch(`/api/casinos/${casinoA}/tables/${tableA}/state`)
      .set('Cookie', as('ownerA'))
      .send({ moneyOnTable: Math.floor(Math.random() * 1000) })
      .expect(200);

  const removeMember = (by: UserKey, casinoId: string, who: UserKey) =>
    request(app.getHttpServer())
      .delete(`/api/casinos/${casinoId}/members/${USERS[who].pseudo}`)
      .set('Cookie', as(by));

  const logout = (cookie?: string) => {
    const r = request(app.getHttpServer()).post('/api/auth/logout');
    return cookie === undefined ? r : r.set('Cookie', cookie);
  };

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

  const resetMemberships = async () => {
    await prisma.membership.deleteMany({
      where: { casino: { name: { startsWith: TAG } } },
    });
    await prisma.membership.createMany({
      data: [
        { userId: ids.ownerA, casinoId: casinoA, role: CasinoRole.OWNER },
        { userId: ids.floorA, casinoId: casinoA, role: CasinoRole.FLOOR },
        { userId: ids.floorA2, casinoId: casinoA, role: CasinoRole.FLOOR },
        { userId: ids.floorAB, casinoId: casinoA, role: CasinoRole.FLOOR },
        { userId: ids.floorAB, casinoId: casinoB, role: CasinoRole.FLOOR },
        { userId: ids.floorB, casinoId: casinoB, role: CasinoRole.FLOOR },
        { userId: ids.adminA, casinoId: casinoA, role: CasinoRole.FLOOR },
      ],
    });
  };

  const cleanFixtures = async () => {
    const inTag = { casino: { name: { startsWith: TAG } } };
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
    expect(process.env.FRONTEND_URL).toBeTruthy();
    ORIGIN = process.env.FRONTEND_URL as string;

    await cleanFixtures();
    await cleanUsers();
    casinoA = await createCasino('A');
    casinoB = await createCasino('B');
    tableA = (
      await prisma.pokerTable.create({
        data: {
          casinoId: casinoA,
          name: `${TAG} table A`,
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
    for (const key of Object.keys(USERS) as UserKey[]) {
      const isAdmin = key === 'adminA' || key === 'boss';
      await register(key, isAdmin ? Role.ADMIN : Role.USER);
      tokens[key] = await login(key);
    }
  });

  beforeEach(async () => {
    await resetMemberships();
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

  // ====================================================== member removed
  describe('a FLOOR removed from casino A', () => {
    it("every socket of his in A's staff room gets staff:revoked { casinoId: A }, once", async () => {
      const s1 = await connectAs('floorA');
      const s2 = await connect(await login('floorA')); // second device
      await joinStaff(s1, casinoA);
      await joinStaff(s2, casinoA);
      const recs = [record(s1, 800), record(s2, 800)];
      await removeMember('ownerA', casinoA, 'floorA').expect(204);
      for (const r of recs) {
        const got = (await r.done()).filter((g) => g.event === 'staff:revoked');
        expect(got).toStrictEqual([
          { event: 'staff:revoked', args: [{ casinoId: casinoA }] },
        ]);
      }
    });

    it("afterwards none of his sockets is in A's staff room, and they hear nothing more from it", async () => {
      const s = await connectAs('floorA');
      await joinStaff(s, casinoA);
      const revoked = next(s, 'staff:revoked');
      await removeMember('ownerA', casinoA, 'floorA').expect(204);
      await revoked;
      expect(await idsIn(casinoStaffRoom(casinoA))).not.toContain(s.id);
      const rec = record(s);
      await touchTableA();
      expect(await rec.done()).toEqual([]);
    });

    it('his sockets stay CONNECTED (removed from a room, not kicked)', async () => {
      const s = await connectAs('floorA');
      await joinStaff(s, casinoA);
      const revoked = next(s, 'staff:revoked');
      await removeMember('ownerA', casinoA, 'floorA').expect(204);
      await revoked;
      await sleep(100);
      expect(s.connected).toBe(true);
    });

    it('he keeps his table rooms: still hears table A through its table room', async () => {
      const s = await connectAs('floorA');
      await joinStaff(s, casinoA);
      await joinTable(s, casinoA, tableA);
      const revoked = next(s, 'staff:revoked');
      await removeMember('ownerA', casinoA, 'floorA').expect(204);
      await revoked;
      expect(await idsIn(tableRoom(tableA))).toContain(s.id);
      const rec = record(s, 800);
      await touchTableA();
      const states = (await rec.done()).filter(
        (g) => g.event === 'table:state',
      );
      expect(states).toHaveLength(1);
    });

    it("he keeps his OTHER casino's staff room", async () => {
      const s = await connectAs('floorAB');
      await joinStaff(s, casinoA);
      await joinStaff(s, casinoB);
      const revoked = next(s, 'staff:revoked');
      await removeMember('ownerA', casinoA, 'floorAB').expect(204);
      await expect(revoked).resolves.toEqual([{ casinoId: casinoA }]);
      expect(await idsIn(casinoStaffRoom(casinoB))).toContain(s.id);
      expect(await idsIn(casinoStaffRoom(casinoA))).not.toContain(s.id);
    });

    it("a socket of his that was NOT in A's staff room gets nothing", async () => {
      const inRoom = await connectAs('floorA');
      const elsewhere = await connect(await login('floorA'));
      await joinStaff(inRoom, casinoA);
      const rec = record(elsewhere, 800);
      await removeMember('ownerA', casinoA, 'floorA').expect(204);
      expect(await rec.done()).toEqual([]);
    });

    it('he cannot come back: staff:join on A is now NOT_FOUND', async () => {
      const s = await connectAs('floorA');
      await joinStaff(s, casinoA);
      const revoked = next(s, 'staff:revoked');
      await removeMember('ownerA', casinoA, 'floorA').expect(204);
      await revoked;
      await expect(
        ask(s, 'staff:join', { casinoId: casinoA }),
      ).resolves.toStrictEqual({ ok: false, code: 'NOT_FOUND' });
    });

    it('nobody else is affected: other member of A, owner, member of B, plain player', async () => {
      const target = await connectAs('floorA');
      const colleague = await connectAs('floorA2');
      const owner = await connectAs('ownerA');
      const memberB = await connectAs('floorB');
      const player = await connectAs('player');
      await joinStaff(target, casinoA);
      await joinStaff(colleague, casinoA);
      await joinStaff(owner, casinoA);
      await joinStaff(memberB, casinoB);
      await joinTable(player, casinoA, tableA);
      const recs = [colleague, owner, memberB, player].map((s) =>
        record(s, 800),
      );
      await removeMember('ownerA', casinoA, 'floorA').expect(204);
      for (const r of recs) {
        expect((await r.done()).map((g) => g.event)).not.toContain(
          'staff:revoked',
        );
      }
      const staffA = await idsIn(casinoStaffRoom(casinoA));
      expect(staffA).toEqual(expect.arrayContaining([colleague.id, owner.id]));
      expect(await idsIn(casinoStaffRoom(casinoB))).toContain(memberB.id);
      expect(await idsIn(tableRoom(tableA))).toContain(player.id);
    });
  });

  // ====================================================== global ADMIN
  describe('a global ADMIN who loses his membership', () => {
    it('is NOT revoked: no staff:revoked, still in the room, still hears it', async () => {
      const s = await connectAs('adminA');
      await joinStaff(s, casinoA);
      const rec = record(s, 800);
      await removeMember('ownerA', casinoA, 'adminA').expect(204);
      expect((await rec.done()).map((g) => g.event)).not.toContain(
        'staff:revoked',
      );
      expect(await idsIn(casinoStaffRoom(casinoA))).toContain(s.id);
      const msg = next(s, 'table:state');
      await touchTableA();
      await expect(msg).resolves.toBeDefined();
    });

    it('the re-check reads the DB, not the handshake: ADMIN demoted in the DB, then membership removed -> revoked', async () => {
      const s = await connectAs('adminA'); // handshake says ADMIN
      await joinStaff(s, casinoA);
      await prisma.user.update({
        where: { id: ids.adminA },
        data: { role: Role.USER },
      });
      try {
        const revoked = next(s, 'staff:revoked');
        await removeMember('ownerA', casinoA, 'adminA').expect(204);
        await expect(revoked).resolves.toEqual([{ casinoId: casinoA }]);
        expect(await idsIn(casinoStaffRoom(casinoA))).not.toContain(s.id);
      } finally {
        await prisma.user.update({
          where: { id: ids.adminA },
          data: { role: Role.ADMIN },
        });
      }
    });
  });

  // ====================================================== ADMIN demoted by an admin
  describe('an ADMIN demoted through PATCH /api/admin/users/:id', () => {
    // Modifie l'utilisateur adminA en tant que `boss`, un autre admin.
    const patchAdminA = (body: object) =>
      request(app.getHttpServer())
        .patch(`/api/admin/users/${ids.adminA}`)
        .set('Cookie', as('boss'))
        .send(body)
        .expect(200);

    afterEach(async () => {
      await prisma.user.update({
        where: { id: ids.adminA },
        data: { role: Role.ADMIN },
      });
    });

    it('loses the staff room of B (no membership), keeps A (FLOOR) and stays connected', async () => {
      const s = await connectAs('adminA');
      await joinStaff(s, casinoA);
      await joinStaff(s, casinoB);
      const rec = record(s, 800);
      await patchAdminA({ role: 'USER' });
      expect(await rec.done()).toStrictEqual([
        { event: 'staff:revoked', args: [{ casinoId: casinoB }] },
      ]);
      expect(await idsIn(casinoStaffRoom(casinoB))).not.toContain(s.id);
      expect(await idsIn(casinoStaffRoom(casinoA))).toContain(s.id);
      expect(s.connected).toBe(true);
    });

    it('another ADMIN in the same staff room is not affected', async () => {
      const target = await connectAs('adminA');
      const boss = await connectAs('boss');
      await joinStaff(target, casinoB);
      await joinStaff(boss, casinoB);
      const rec = record(boss, 800);
      await patchAdminA({ role: 'USER' });
      expect(await rec.done()).toEqual([]);
      expect(await idsIn(casinoStaffRoom(casinoB))).toEqual([boss.id]);
    });

    it('an update without a role revokes nobody', async () => {
      const s = await connectAs('adminA');
      await joinStaff(s, casinoB);
      const rec = record(s, 800);
      await patchAdminA({ firstName: 'Renamed' });
      expect(await rec.done()).toEqual([]);
      expect(await idsIn(casinoStaffRoom(casinoB))).toContain(s.id);
    });
  });

  // ====================================================== changes that keep access
  describe('membership changes that keep access revoke nobody', () => {
    it('role change OWNER <-> FLOOR (by an ADMIN): the member stays, nothing sent', async () => {
      const s = await connectAs('floorA');
      await joinStaff(s, casinoA);
      const rec = record(s, 800);
      await request(app.getHttpServer())
        .patch(`/api/casinos/${casinoA}/members/${USERS.floorA.pseudo}`)
        .set('Cookie', as('adminA'))
        .send({ role: 'OWNER' })
        .expect(200);
      expect((await rec.done()).map((g) => g.event)).not.toContain(
        'staff:revoked',
      );
      expect(await idsIn(casinoStaffRoom(casinoA))).toContain(s.id);
    });

    it('adding a member: nobody is revoked, and the new member is NOT joined automatically', async () => {
      const newcomer = await connectAs('player');
      const staff = await connectAs('floorA');
      await joinStaff(staff, casinoA);
      const recs = [record(newcomer, 800), record(staff, 800)];
      await request(app.getHttpServer())
        .post(`/api/casinos/${casinoA}/members`)
        .set('Cookie', as('ownerA'))
        .send({ pseudo: USERS.player.pseudo, role: 'FLOOR' })
        .expect(201);
      for (const r of recs) {
        expect((await r.done()).map((g) => g.event)).not.toContain(
          'staff:revoked',
        );
      }
      expect(await idsIn(casinoStaffRoom(casinoA))).not.toContain(newcomer.id);
      // ...but he may now join by himself
      await joinStaff(newcomer, casinoA);
    });
  });

  // ====================================================== refused changes
  describe('refused HTTP changes change nothing', () => {
    it.each<[string, () => request.Test]>([
      [
        'a FLOOR tries to remove a colleague',
        () => removeMember('floorA2', casinoA, 'floorA'),
      ],
      ['a plain player tries', () => removeMember('player', casinoA, 'floorA')],
      [
        'a FLOOR of B tries on A',
        () => removeMember('floorB', casinoA, 'floorA'),
      ],
    ])(
      '%s -> refused, the member keeps the room, nothing sent',
      async (_l, act) => {
        const s = await connectAs('floorA');
        await joinStaff(s, casinoA);
        const rec = record(s);
        const res = await act();
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(await rec.done()).toEqual([]);
        expect(await idsIn(casinoStaffRoom(casinoA))).toContain(s.id);
      },
    );

    it('removing an unknown pseudo -> 404, nobody touched', async () => {
      const s = await connectAs('floorA');
      await joinStaff(s, casinoA);
      const rec = record(s);
      await request(app.getHttpServer())
        .delete(`/api/casinos/${casinoA}/members/nobody-here`)
        .set('Cookie', as('ownerA'))
        .expect(404);
      expect(await rec.done()).toEqual([]);
    });
  });

  // ====================================================== failures stay on our side
  describe('a broken socket layer never breaks HTTP', () => {
    it('removal still answers 204 and the membership is really gone', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const s = await connectAs('floorA');
      await joinStaff(s, casinoA);
      jest.spyOn(gateway.server, 'in').mockImplementation(() => {
        throw new Error('adapter down');
      });
      jest.spyOn(gateway.server, 'to').mockImplementation(() => {
        throw new Error('adapter down');
      });
      await removeMember('ownerA', casinoA, 'floorA').expect(204);
      await sleep(200);
      const m = await prisma.membership.findFirst({
        where: { casinoId: casinoA, userId: ids.floorA },
      });
      expect(m).toBeNull();
    });
  });

  // ====================================================== logout
  describe("logout ends THIS session's sockets only", () => {
    it('every socket (tab) of the session is disconnected by the server', async () => {
      const token = await login('player');
      const tab1 = await connect(token);
      const tab2 = await connect(token);
      const ends = [disconnected(tab1), disconnected(tab2)];
      await logout(withCookie(token)).expect(204);
      await expect(Promise.all(ends)).resolves.toEqual([
        'io server disconnect',
        'io server disconnect',
      ]);
    });

    it('another device of the same user stays connected', async () => {
      const laptop = await login('player');
      const phone = await login('player');
      const sLaptop = await connect(laptop);
      const sPhone = await connect(phone);
      const end = disconnected(sLaptop);
      await logout(withCookie(laptop)).expect(204);
      await end;
      await sleep(SILENCE_MS);
      expect(sPhone.connected).toBe(true);
      await expect(
        ask(sPhone, 'staff:join', { casinoId: casinoB }),
      ).resolves.toMatchObject({
        ok: false,
      }); // still answers
    });

    it('two logins in the SAME second are still two sessions', async () => {
      const [a, b] = await Promise.all([login('player'), login('player')]);
      const sA = await connect(a);
      const sB = await connect(b);
      const end = disconnected(sA);
      await logout(withCookie(a)).expect(204);
      await end;
      await sleep(SILENCE_MS);
      expect(sB.connected).toBe(true);
    });

    it('other users are untouched', async () => {
      const token = await login('player');
      const s = await connect(token);
      const other = await connectAs('floorB');
      const end = disconnected(s);
      await logout(withCookie(token)).expect(204);
      await end;
      await sleep(SILENCE_MS);
      expect(other.connected).toBe(true);
    });

    it.each<[string, string | undefined]>([
      ['no cookie', undefined],
      ['garbage cookie', withCookie('not.a.token')],
      ['cookie of nobody', `${COOKIE_NAME}=`],
    ])(
      'logout with %s -> 204 and nobody is disconnected',
      async (_l, cookie) => {
        const s = await connectAs('player');
        await logout(cookie).expect(204);
        await sleep(SILENCE_MS);
        expect(s.connected).toBe(true);
      },
    );

    it('logout still clears the cookie when sockets are ended', async () => {
      const token = await login('player');
      await connect(token);
      const res = await logout(withCookie(token)).expect(204);
      const set = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
      expect(set.some((c) => c.startsWith(`${COOKIE_NAME}=;`))).toBe(true);
    });

    it('a logout of a session with no socket open is fine', async () => {
      const token = await login('player');
      await logout(withCookie(token)).expect(204);
    });
  });
  // ====================================================== review: staff:join
  // PR review: staff:join checked access THEN joined. A removal committed between
  // the two was missed by the listener (socket not in the room yet) and the socket
  // then stayed in the staff room for good. Rules now:
  //  - staff:join JOINS FIRST, then checks: a removal committed at any moment is
  //    either seen by the check or finds the socket in the room (listener revokes);
  //  - the check is the same as the listener's: user re-read FROM THE DB (role,
  //    deletedAt), never the handshake copy in socket.data.user;
  //  - any failure after the join leaves the room: ok:false = not in the room.
  describe('staff:join (PR review: join first, check from the DB)', () => {
    const access = () => app.get(CasinosAccessService);

    it('a removal committed DURING the join is not missed: the socket ends up revoked and out', async () => {
      const s = await connectAs('floorA');
      const real = access().assertAccess.bind(access());
      let raced = false;
      jest
        .spyOn(access(), 'assertAccess')
        .mockImplementation(async (...args) => {
          const result = await real(...args); // passes: still a member here
          if (!raced) {
            raced = true;
            // the removal commits while staff:join is still in progress
            await removeMember('ownerA', casinoA, 'floorA').expect(204);
            await sleep(200); // let the listener run
          }
          return result;
        });
      const revoked = next(s, 'staff:revoked').catch(() => null);
      const ack = await ask(s, 'staff:join', { casinoId: casinoA });
      await sleep(300);
      // whatever the ack said, the socket must NOT be left in the room
      expect(await idsIn(casinoStaffRoom(casinoA))).not.toContain(s.id);
      if (ack.ok) {
        // it was told it was in: it must then have been told it is out
        await expect(revoked).resolves.toEqual([{ casinoId: casinoA }]);
      }
      // and it hears nothing from the staff room afterwards
      const rec = record(s);
      await touchTableA();
      expect(await rec.done()).toEqual([]);
    });

    it('the access is checked while the socket is ALREADY in the room (join first)', async () => {
      const s = await connectAs('floorA');
      const real = access().assertAccess.bind(access());
      let inRoomAtCheck: boolean | undefined;
      jest
        .spyOn(access(), 'assertAccess')
        .mockImplementation(async (...args) => {
          if (inRoomAtCheck === undefined)
            inRoomAtCheck = (await idsIn(casinoStaffRoom(casinoA))).includes(
              s.id as string,
            );
          return real(...args);
        });
      await joinStaff(s, casinoA);
      expect(inRoomAtCheck).toBe(true);
    });

    it('the global role is read from the DB: an ADMIN demoted after connecting is refused', async () => {
      // adminA is a FLOOR member of A: remove that so only the ADMIN role could let him in
      await prisma.membership.deleteMany({
        where: { casinoId: casinoA, userId: ids.adminA },
      });
      const s = await connectAs('adminA'); // handshake says ADMIN
      await prisma.user.update({
        where: { id: ids.adminA },
        data: { role: Role.USER },
      });
      try {
        await expect(
          ask(s, 'staff:join', { casinoId: casinoA }),
        ).resolves.toStrictEqual({ ok: false, code: 'NOT_FOUND' });
        expect(await idsIn(casinoStaffRoom(casinoA))).not.toContain(s.id);
      } finally {
        await prisma.user.update({
          where: { id: ids.adminA },
          data: { role: Role.ADMIN },
        });
      }
    });

    it('...and the reverse: a user promoted ADMIN after connecting is let in', async () => {
      const s = await connectAs('player'); // handshake says USER, not a member
      await prisma.user.update({
        where: { id: ids.player },
        data: { role: Role.ADMIN },
      });
      try {
        await joinStaff(s, casinoA);
      } finally {
        await prisma.user.update({
          where: { id: ids.player },
          data: { role: Role.USER },
        });
      }
    });

    it('a user deleted after connecting is refused, even if still a member', async () => {
      const s = await connectAs('floorA');
      await prisma.user.update({
        where: { id: ids.floorA },
        data: { deletedAt: new Date() },
      });
      try {
        await expect(
          ask(s, 'staff:join', { casinoId: casinoA }),
        ).resolves.toStrictEqual({ ok: false, code: 'NOT_FOUND' });
        expect(await idsIn(casinoStaffRoom(casinoA))).not.toContain(s.id);
      } finally {
        await prisma.user.update({
          where: { id: ids.floorA },
          data: { deletedAt: null },
        });
      }
    });

    it('every refusal is the same NOT_FOUND and leaves the socket out', async () => {
      const cases: [UserKey, string][] = [
        ['player', casinoA], // not a member
        ['floorB', casinoA], // member of another casino
        ['floorA', '99999999-9999-4999-8999-999999999999'], // no such casino
      ];
      const seen = new Set<string>();
      for (const [who, casinoId] of cases) {
        const s = await connectAs(who);
        const ack = await ask(s, 'staff:join', { casinoId });
        seen.add(JSON.stringify(ack));
        expect(await idsIn(casinoStaffRoom(casinoId))).not.toContain(s.id);
      }
      expect([...seen]).toEqual([
        JSON.stringify({ ok: false, code: 'NOT_FOUND' }),
      ]);
    });

    it('DB down during the check -> exactly INTERNAL, and not in the room', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const s = await connectAs('floorA');
      jest
        .spyOn(access(), 'assertAccess')
        .mockRejectedValueOnce(new Error('connection refused'));
      await expect(
        ask(s, 'staff:join', { casinoId: casinoA }),
      ).resolves.toStrictEqual({ ok: false, code: 'INTERNAL' });
      expect(await idsIn(casinoStaffRoom(casinoA))).not.toContain(s.id);
    });

    it('already in the room, then a failing rejoin -> OUT (ok:false = not in the room)', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const s = await connectAs('floorA');
      await joinStaff(s, casinoA);
      jest
        .spyOn(access(), 'assertAccess')
        .mockRejectedValueOnce(new Error('connection refused'));
      await expect(
        ask(s, 'staff:join', { casinoId: casinoA }),
      ).resolves.toMatchObject({ ok: false });
      expect(await idsIn(casinoStaffRoom(casinoA))).not.toContain(s.id);
    });

    it('a refused staff:join does not cost the socket its other rooms', async () => {
      const s = await connectAs('floorA');
      await joinStaff(s, casinoA);
      await joinTable(s, casinoA, tableA);
      await expect(
        ask(s, 'staff:join', { casinoId: casinoB }),
      ).resolves.toStrictEqual({ ok: false, code: 'NOT_FOUND' });
      expect(await idsIn(casinoStaffRoom(casinoA))).toContain(s.id);
      expect(await idsIn(tableRoom(tableA))).toContain(s.id);
    });

    it('a successful staff:join is still exactly { ok: true }', async () => {
      const s = await connectAs('floorA');
      await expect(
        ask(s, 'staff:join', { casinoId: casinoA }),
      ).resolves.toStrictEqual({ ok: true });
      expect(await idsIn(casinoStaffRoom(casinoA))).toContain(s.id);
    });
  });
});
