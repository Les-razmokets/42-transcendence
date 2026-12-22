import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import {
  ForbiddenException,
  INestApplication,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { WebsocketsListener } from '../websockets.listener';
import { WebsocketsGateway } from '../websockets.gateway';
import { PrismaService } from '../../prisma/prisma.service';
import { TablesService } from '../../tables/tables.service';
import { UsersService } from '../../users/users.service';
import { CasinosAccessService } from '../../casinos/casinos-access.service';
import { WsStaffAccessService } from '../websockets.staff-access.service';
import { DOMAIN_EVENTS } from '../../common/domain-events';
import {
  casinoIdOfStaffRoom,
  casinoStaffRoom,
  tableRoom,
  userRoom,
} from '../utils/rooms';

/*
 * Issue 7, unit level: membership.changed and session.ended -> what each socket
 * receives, which rooms it ends up in, whether it is still connected.
 * Behaviour only: events go through the REAL EventEmitter2 (so the @OnEvent names
 * are tested too), the Socket.IO server is an in-memory fake with real rooms, the
 * DB is an in-memory store with the same rules as the real services.
 *
 * Rules (from the plan):
 *  - membership.changed { casinoId, userId }: re-check that user's access to the
 *    casino's staff room FROM THE DB (deleted user, missing user, no membership
 *    -> refused; global ADMIN -> allowed). Refused: each of HIS sockets IN THAT
 *    staff room gets `staff:revoked { casinoId }` and leaves it; nothing else
 *    changes (other rooms, other sockets, other users, connection).
 *    If none of his sockets is in that room: nothing to do, no DB read.
 *    A real failure (DB down, adapter down): logged, nothing changes, never thrown.
 *  - session.ended { userId, sessionId }: every socket of THAT user with THAT
 *    session id is disconnected by the server; nothing else is.
 */

const CASINO_A = 'casino-a';
const CASINO_B = 'casino-b';
const FLOOR_ID = 'u-floor';
const ADMIN_ID = 'u-admin';
const OTHER_ID = 'u-other';
const STAFF_A = casinoStaffRoom(CASINO_A);
const STAFF_B = casinoStaffRoom(CASINO_B);
const TABLE_ROOM = tableRoom('table-1');

// ------------------------------------------------------------ fake Socket.IO
type Msg = { event: string; args: unknown[] };
type Data = {
  user: { id: string; role: string; exp: number; sessionId: string };
};

class Client {
  rooms = new Set<string>();
  inbox: Msg[] = [];
  connected = true;
  constructor(
    readonly id: string,
    readonly data: Data,
  ) {}
  got(event: string) {
    return this.inbox.filter((m) => m.event === event).map((m) => m.args);
  }
}

class FakeIo {
  clients: Client[] = [];
  broken: Error | null = null;

  connect(
    id: string,
    userId: string,
    sessionId: string,
    ...rooms: string[]
  ): Client {
    const c = new Client(id, {
      user: { id: userId, role: 'USER', exp: 9e9, sessionId },
    });
    c.rooms.add(id);
    c.rooms.add(userRoom(userId));
    rooms.forEach((r) => c.rooms.add(r));
    this.clients.push(c);
    return c;
  }

  private check() {
    if (this.broken) throw this.broken;
  }

  // A remote socket as fetchSockets returns it: a snapshot of rooms + data,
  // and actions that apply to the real socket.
  private remote(c: Client) {
    return {
      id: c.id,
      rooms: new Set(c.rooms),
      data: c.data,
      emit: (event: string, ...args: unknown[]) => {
        this.check();
        if (c.connected) c.inbox.push({ event, args });
        return true;
      },
      join: (r: string | string[]) => {
        this.check();
        (Array.isArray(r) ? r : [r]).forEach((x) => c.rooms.add(x));
      },
      leave: (r: string) => {
        this.check();
        c.rooms.delete(r);
      },
      disconnect: () => {
        this.check();
        c.connected = false;
        c.rooms.clear();
      },
    };
  }

  private select(include: string[], exclude: string[] = []) {
    const targets = () =>
      this.clients.filter(
        (c) =>
          c.connected &&
          (include.length === 0 || include.some((r) => c.rooms.has(r))) &&
          !exclude.some((r) => c.rooms.has(r)),
      );
    const sel = {
      to: (r: string | string[]) =>
        this.select([...include, ...(Array.isArray(r) ? r : [r])], exclude),
      in: (r: string | string[]) => sel.to(r),
      except: (r: string | string[]) =>
        this.select(include, [...exclude, ...(Array.isArray(r) ? r : [r])]),
      emit: (event: string, ...args: unknown[]) => {
        this.check();
        targets().forEach((c) => c.inbox.push({ event, args }));
        return true;
      },
      socketsJoin: (r: string) => {
        this.check();
        targets().forEach((c) => c.rooms.add(r));
      },
      socketsLeave: (r: string) => {
        this.check();
        targets().forEach((c) => c.rooms.delete(r));
      },
      disconnectSockets: () => {
        this.check();
        targets().forEach((c) => {
          c.connected = false;
          c.rooms.clear();
        });
      },
      fetchSockets: () => {
        this.check();
        return Promise.resolve(targets().map((c) => this.remote(c)));
      },
    };
    return sel;
  }

  to(r: string | string[]) {
    return this.select([]).to(r);
  }
  in(r: string | string[]) {
    return this.select([]).in(r);
  }
  except(r: string | string[]) {
    return this.select([]).except(r);
  }
  emit(event: string, ...args: unknown[]) {
    return this.select([]).emit(event, ...args);
  }
  socketsLeave(r: string) {
    this.select([]).socketsLeave(r);
  }
  socketsJoin(r: string) {
    this.select([]).socketsJoin(r);
  }
  disconnectSockets() {
    this.select([]).disconnectSockets();
  }
  fetchSockets() {
    return this.select([]).fetchSockets();
  }
}

// ------------------------------------------------------------ fake DB
type DbUser = { id: string; role: 'USER' | 'ADMIN'; deletedAt: Date | null };

class Db {
  users = new Map<string, DbUser>();
  // `${casinoId}|${userId}` -> role
  memberships = new Map<string, 'OWNER' | 'FLOOR'>();
  down: Error | null = null;
  reads = 0;

  // UsersService.findById: the row, deleted or not; 404 if missing.
  findById = (id: string) => {
    this.reads += 1;
    if (this.down) return Promise.reject(this.down);
    const u = this.users.get(id);
    if (!u) return Promise.reject(new NotFoundException());
    return Promise.resolve({ ...u });
  };

  // CasinosAccessService.assertAccess: ADMIN passes; otherwise a membership
  // at FLOOR level or above, else the same 404 (does not reveal the casino).
  assertAccess = (
    user: { id: string; role: string },
    casinoId: string,
  ): Promise<void> => {
    this.reads += 1;
    if (this.down) return Promise.reject(this.down);
    if (user.role === 'ADMIN') return Promise.resolve();
    if (this.memberships.has(`${casinoId}|${user.id}`))
      return Promise.resolve();
    return Promise.reject(new NotFoundException());
  };
}

describe('WebsocketsListener, issue 7 (behaviour)', () => {
  let app: INestApplication;
  let emitter: EventEmitter2;
  let io: FakeIo;
  let db: Db;
  let logError: jest.SpiedFunction<Logger['error']>;

  beforeEach(async () => {
    io = new FakeIo();
    db = new Db();
    db.users.set(FLOOR_ID, { id: FLOOR_ID, role: 'USER', deletedAt: null });
    db.users.set(ADMIN_ID, { id: ADMIN_ID, role: 'ADMIN', deletedAt: null });
    db.users.set(OTHER_ID, { id: OTHER_ID, role: 'USER', deletedAt: null });
    db.memberships.set(`${CASINO_A}|${OTHER_ID}`, 'FLOOR');
    db.memberships.set(`${CASINO_B}|${FLOOR_ID}`, 'FLOOR');
    // FLOOR_ID is NOT a member of A any more: the change already happened.

    logError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        WebsocketsListener,
        WsStaffAccessService,
        { provide: WebsocketsGateway, useValue: { server: io } },
        { provide: TablesService, useValue: {} },
        { provide: PrismaService, useValue: {} },
        { provide: UsersService, useValue: { findById: db.findById } },
        {
          provide: CasinosAccessService,
          useValue: { assertAccess: db.assertAccess },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    emitter = app.get(EventEmitter2);
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  const membershipChanged = (userId: string, casinoId = CASINO_A) =>
    emitter.emitAsync(DOMAIN_EVENTS.MEMBERSHIP_CHANGED, { casinoId, userId });
  // Émet un changement de rôle et attend la fin des listeners.
  const roleChanged = (userId: string) =>
    emitter.emitAsync(DOMAIN_EVENTS.USER_ROLE_CHANGED, { userId });
  const sessionEnded = (userId: string, sessionId: string) =>
    emitter.emitAsync(DOMAIN_EVENTS.SESSION_ENDED, { userId, sessionId });
  const snapshot = () =>
    io.clients.map(
      (c) => `${c.id}:${c.connected}:${[...c.rooms].sort().join(',')}`,
    );

  // ====================================================== membership.changed
  describe('membership.changed, access refused (no longer a member)', () => {
    it('each of his sockets in the staff room gets staff:revoked { casinoId }, once', async () => {
      const tab = io.connect('tab', FLOOR_ID, 's1', STAFF_A);
      const phone = io.connect('phone', FLOOR_ID, 's2', STAFF_A);
      await membershipChanged(FLOOR_ID);
      for (const c of [tab, phone]) {
        expect(c.inbox).toStrictEqual([
          { event: 'staff:revoked', args: [{ casinoId: CASINO_A }] },
        ]);
      }
    });

    it('they leave the staff room and nothing else: table room, other casino, personal room kept', async () => {
      const s = io.connect('s', FLOOR_ID, 's1', STAFF_A, STAFF_B, TABLE_ROOM);
      await membershipChanged(FLOOR_ID);
      expect(s.rooms.has(STAFF_A)).toBe(false);
      expect(s.rooms.has(STAFF_B)).toBe(true);
      expect(s.rooms.has(TABLE_ROOM)).toBe(true);
      expect(s.rooms.has(userRoom(FLOOR_ID))).toBe(true);
    });

    it('they stay connected (removed from a room, not kicked)', async () => {
      const s = io.connect('s', FLOOR_ID, 's1', STAFF_A);
      await membershipChanged(FLOOR_ID);
      expect(s.connected).toBe(true);
    });

    it('his socket that is NOT in the staff room gets nothing and keeps its rooms', async () => {
      io.connect('inRoom', FLOOR_ID, 's1', STAFF_A);
      const elsewhere = io.connect('elsewhere', FLOOR_ID, 's2', TABLE_ROOM);
      await membershipChanged(FLOOR_ID);
      expect(elsewhere.inbox).toEqual([]);
      expect(elsewhere.rooms.has(TABLE_ROOM)).toBe(true);
    });

    it('other people in the same staff room get nothing and stay', async () => {
      io.connect('target', FLOOR_ID, 's1', STAFF_A);
      const colleague = io.connect('colleague', OTHER_ID, 's9', STAFF_A);
      const admin = io.connect('admin', ADMIN_ID, 's8', STAFF_A);
      await membershipChanged(FLOOR_ID);
      for (const c of [colleague, admin]) {
        expect(c.inbox).toEqual([]);
        expect(c.rooms.has(STAFF_A)).toBe(true);
      }
    });

    it('a user deleted (deletedAt set) but still a member is refused', async () => {
      db.users.set(OTHER_ID, {
        id: OTHER_ID,
        role: 'USER',
        deletedAt: new Date(),
      });
      const s = io.connect('s', OTHER_ID, 's1', STAFF_A);
      await membershipChanged(OTHER_ID);
      expect(s.got('staff:revoked')).toHaveLength(1);
      expect(s.rooms.has(STAFF_A)).toBe(false);
    });

    it('a user missing from the DB is refused', async () => {
      db.users.delete(OTHER_ID);
      const s = io.connect('s', OTHER_ID, 's1', STAFF_A);
      await membershipChanged(OTHER_ID);
      expect(s.got('staff:revoked')).toHaveLength(1);
      expect(s.rooms.has(STAFF_A)).toBe(false);
    });

    it('a refusal is not an error: nothing logged at error level', async () => {
      io.connect('s', FLOOR_ID, 's1', STAFF_A);
      await membershipChanged(FLOOR_ID);
      expect(logError).not.toHaveBeenCalled();
    });
  });

  describe('membership.changed, access still granted', () => {
    it('still a member (e.g. role change): nothing sent, nothing changes', async () => {
      io.connect('s', OTHER_ID, 's1', STAFF_A);
      const before = snapshot();
      await membershipChanged(OTHER_ID);
      expect(io.clients.flatMap((c) => c.inbox)).toEqual([]);
      expect(snapshot()).toEqual(before);
    });

    it('a global ADMIN without membership keeps the room (the DB says ADMIN)', async () => {
      const s = io.connect('s', ADMIN_ID, 's1', STAFF_A);
      await membershipChanged(ADMIN_ID);
      expect(s.inbox).toEqual([]);
      expect(s.rooms.has(STAFF_A)).toBe(true);
    });

    it('the role is read from the DB, not from the socket: an ADMIN demoted in the DB is refused', async () => {
      const s = io.connect('s', ADMIN_ID, 's1', STAFF_A);
      s.data.user.role = 'ADMIN'; // what the handshake saw
      db.users.set(ADMIN_ID, { id: ADMIN_ID, role: 'USER', deletedAt: null });
      await membershipChanged(ADMIN_ID);
      expect(s.got('staff:revoked')).toHaveLength(1);
      expect(s.rooms.has(STAFF_A)).toBe(false);
    });

    it('the socket role never grants access: a socket claiming ADMIN, DB says USER non-member -> refused', async () => {
      const s = io.connect('s', FLOOR_ID, 's1', STAFF_A);
      s.data.user.role = 'ADMIN';
      await membershipChanged(FLOOR_ID);
      expect(s.rooms.has(STAFF_A)).toBe(false);
    });
  });

  describe('membership.changed, scope', () => {
    it('the change is about casino A: his room of casino B is never touched', async () => {
      const s = io.connect('s', FLOOR_ID, 's1', STAFF_B);
      await membershipChanged(FLOOR_ID, CASINO_A);
      expect(s.inbox).toEqual([]);
      expect(s.rooms.has(STAFF_B)).toBe(true);
    });

    it('none of his sockets is in the staff room: nothing to do, no DB read', async () => {
      io.connect('s', FLOOR_ID, 's1', TABLE_ROOM);
      db.down = new Error('db down'); // a read would fail and log
      await membershipChanged(FLOOR_ID);
      expect(db.reads).toBe(0);
      expect(logError).not.toHaveBeenCalled();
    });

    it('he has no socket at all: nothing happens', async () => {
      io.connect('colleague', OTHER_ID, 's9', STAFF_A);
      const before = snapshot();
      await membershipChanged(FLOOR_ID);
      expect(snapshot()).toEqual(before);
      expect(io.clients.flatMap((c) => c.inbox)).toEqual([]);
    });
  });

  describe('membership.changed, failures (logged, never thrown, nothing changes)', () => {
    it('DB down: nobody is revoked (a crash is not a refusal)', async () => {
      const s = io.connect('s', FLOOR_ID, 's1', STAFF_A);
      db.down = new Error('db down');
      await expect(membershipChanged(FLOOR_ID)).resolves.toBeDefined();
      expect(s.inbox).toEqual([]);
      expect(s.rooms.has(STAFF_A)).toBe(true);
      expect(logError).toHaveBeenCalled();
    });

    it('the access check fails with something else than 404/403: nobody is revoked', async () => {
      const s = io.connect('s', FLOOR_ID, 's1', STAFF_A);
      db.assertAccess = () => Promise.reject(new Error('unexpected'));
      // re-provide is not possible after init: patch the stub the module holds
      const access = app.get(CasinosAccessService) as unknown as {
        assertAccess: unknown;
      };
      access.assertAccess = db.assertAccess;
      await membershipChanged(FLOOR_ID);
      expect(s.rooms.has(STAFF_A)).toBe(true);
      expect(logError).toHaveBeenCalled();
    });

    it('a 403 from the access check counts as refused, like a 404', async () => {
      const s = io.connect('s', OTHER_ID, 's1', STAFF_A);
      const access = app.get(CasinosAccessService) as unknown as {
        assertAccess: unknown;
      };
      access.assertAccess = () => Promise.reject(new ForbiddenException());
      await membershipChanged(OTHER_ID);
      expect(s.got('staff:revoked')).toHaveLength(1);
      expect(s.rooms.has(STAFF_A)).toBe(false);
    });

    it('adapter down: resolves, error logged', async () => {
      io.connect('s', FLOOR_ID, 's1', STAFF_A);
      io.broken = new Error('adapter down');
      await expect(membershipChanged(FLOOR_ID)).resolves.toBeDefined();
      expect(logError).toHaveBeenCalled();
    });

    it('the error log names the user and the casino', async () => {
      io.connect('s', FLOOR_ID, 's1', STAFF_A);
      db.down = new Error('db down');
      await membershipChanged(FLOOR_ID);
      const text = JSON.stringify(logError.mock.calls, (_k, v: unknown) =>
        v instanceof Error ? v.message : v,
      );
      expect(text).toContain(FLOOR_ID);
      expect(text).toContain(CASINO_A);
    });
  });

  // ====================================================== user.role-changed
  describe('user.role-changed', () => {
    // Rétrograde l'admin en simple USER dans la fausse base.
    const demote = () =>
      db.users.set(ADMIN_ID, { id: ADMIN_ID, role: 'USER', deletedAt: null });

    it('demoted ADMIN: out of EVERY staff room, told once per casino, still connected', async () => {
      const s = io.connect('s', ADMIN_ID, 's1', STAFF_A, STAFF_B, TABLE_ROOM);
      demote();
      await roleChanged(ADMIN_ID);
      expect(s.got('staff:revoked')).toEqual([
        [{ casinoId: CASINO_A }],
        [{ casinoId: CASINO_B }],
      ]);
      expect([...s.rooms].sort()).toEqual(
        ['s', TABLE_ROOM, userRoom(ADMIN_ID)].sort(),
      );
      expect(s.connected).toBe(true);
    });

    it('two tabs, each in a different or the same room: each told once per room', async () => {
      const tab = io.connect('tab', ADMIN_ID, 's1', STAFF_A);
      const phone = io.connect('phone', ADMIN_ID, 's2', STAFF_A, STAFF_B);
      demote();
      await roleChanged(ADMIN_ID);
      expect(tab.got('staff:revoked')).toHaveLength(1);
      expect(phone.got('staff:revoked')).toHaveLength(2);
    });

    it('demoted but still a member of A: keeps A, loses B', async () => {
      db.memberships.set(`${CASINO_A}|${ADMIN_ID}`, 'FLOOR');
      const s = io.connect('s', ADMIN_ID, 's1', STAFF_A, STAFF_B);
      demote();
      await roleChanged(ADMIN_ID);
      expect(s.got('staff:revoked')).toEqual([[{ casinoId: CASINO_B }]]);
      expect(s.rooms.has(STAFF_A)).toBe(true);
      expect(s.rooms.has(STAFF_B)).toBe(false);
    });

    it('still ADMIN in the DB, or other users: nothing changes', async () => {
      io.connect('s', ADMIN_ID, 's1', STAFF_A);
      io.connect('colleague', OTHER_ID, 's9', STAFF_A);
      const before = snapshot();
      await roleChanged(ADMIN_ID);
      expect(snapshot()).toEqual(before);
      expect(io.clients.flatMap((c) => c.inbox)).toEqual([]);
    });

    it('in no staff room: no DB read', async () => {
      io.connect('s', ADMIN_ID, 's1', TABLE_ROOM);
      await roleChanged(ADMIN_ID);
      expect(db.reads).toBe(0);
    });

    it('DB down: nobody is revoked, error logged, nothing thrown', async () => {
      const s = io.connect('s', ADMIN_ID, 's1', STAFF_A);
      db.down = new Error('db down');
      await expect(roleChanged(ADMIN_ID)).resolves.toBeDefined();
      expect(s.rooms.has(STAFF_A)).toBe(true);
      expect(logError).toHaveBeenCalled();
    });

    it('adapter down: resolves, error logged', async () => {
      io.connect('s', ADMIN_ID, 's1', STAFF_A);
      io.broken = new Error('adapter down');
      await expect(roleChanged(ADMIN_ID)).resolves.toBeDefined();
      expect(logError).toHaveBeenCalled();
    });

    it('casinoIdOfStaffRoom reads back casinoStaffRoom, and nothing else', () => {
      expect(casinoIdOfStaffRoom(STAFF_A)).toBe(CASINO_A);
      for (const room of [TABLE_ROOM, userRoom(ADMIN_ID), 'socket-id', ''])
        expect(casinoIdOfStaffRoom(room)).toBeNull();
    });
  });

  // ====================================================== session.ended
  describe('session.ended', () => {
    it('every socket (tab) of that session is disconnected', async () => {
      const t1 = io.connect('t1', FLOOR_ID, 'laptop', STAFF_A);
      const t2 = io.connect('t2', FLOOR_ID, 'laptop', TABLE_ROOM);
      await sessionEnded(FLOOR_ID, 'laptop');
      expect(t1.connected).toBe(false);
      expect(t2.connected).toBe(false);
    });

    it('another session of the same user stays connected, rooms intact', async () => {
      io.connect('laptop', FLOOR_ID, 'laptop', STAFF_A);
      const phone = io.connect('phone', FLOOR_ID, 'phone', STAFF_B);
      await sessionEnded(FLOOR_ID, 'laptop');
      expect(phone.connected).toBe(true);
      expect(phone.rooms.has(STAFF_B)).toBe(true);
    });

    it('another user with the same session id string is untouched (scoped to the user)', async () => {
      io.connect('mine', FLOOR_ID, 'same', STAFF_A);
      const theirs = io.connect('theirs', OTHER_ID, 'same', STAFF_A);
      await sessionEnded(FLOOR_ID, 'same');
      expect(theirs.connected).toBe(true);
    });

    it('a session with no socket: nothing happens, no error', async () => {
      const s = io.connect('s', FLOOR_ID, 'phone', STAFF_A);
      await expect(sessionEnded(FLOOR_ID, 'laptop')).resolves.toBeDefined();
      expect(s.connected).toBe(true);
      expect(logError).not.toHaveBeenCalled();
    });

    it('nobody receives a message: the disconnection itself is the signal', async () => {
      const s = io.connect('s', FLOOR_ID, 'laptop', STAFF_A);
      const other = io.connect('o', OTHER_ID, 'x', STAFF_A);
      await sessionEnded(FLOOR_ID, 'laptop');
      expect(s.inbox).toEqual([]);
      expect(other.inbox).toEqual([]);
    });

    it('does not need the DB', async () => {
      const s = io.connect('s', FLOOR_ID, 'laptop');
      db.down = new Error('db down');
      await sessionEnded(FLOOR_ID, 'laptop');
      expect(s.connected).toBe(false);
      expect(db.reads).toBe(0);
    });

    it('adapter down: resolves, error logged', async () => {
      io.connect('s', FLOOR_ID, 'laptop');
      io.broken = new Error('adapter down');
      await expect(sessionEnded(FLOOR_ID, 'laptop')).resolves.toBeDefined();
      expect(logError).toHaveBeenCalled();
    });
  });

  it('an emit from the services never throws, whatever happens in the listener', () => {
    io.broken = new Error('adapter down');
    db.down = new Error('db down');
    expect(() =>
      emitter.emit(DOMAIN_EVENTS.MEMBERSHIP_CHANGED, {
        casinoId: CASINO_A,
        userId: FLOOR_ID,
      }),
    ).not.toThrow();
    expect(() =>
      emitter.emit(DOMAIN_EVENTS.SESSION_ENDED, {
        userId: FLOOR_ID,
        sessionId: 'x',
      }),
    ).not.toThrow();
  });
});
