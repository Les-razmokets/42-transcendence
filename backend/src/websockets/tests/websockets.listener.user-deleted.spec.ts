import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { WebsocketsListener } from '../websockets.listener';
import { WebsocketsGateway } from '../websockets.gateway';
import { PrismaService } from '../../prisma/prisma.service';
import { TablesService } from '../../tables/tables.service';
import { WsStaffAccessService } from '../websockets.staff-access.service';
import { DOMAIN_EVENTS } from '../../common/domain-events';
import { casinoStaffRoom, tableRoom, userRoom } from '../utils/rooms';

/*
 * Écrit à partir du ticket RGPD, pas du code. Sur user.deleted { userId, ... } :
 * TOUS les sockets de cet utilisateur sont déconnectés (toutes ses sessions, tous
 * ses appareils, quelles que soient ses rooms). Ceux des autres utilisateurs ne
 * bougent pas. Une panne de l'adapter est loguée, jamais relancée.
 * Le serveur Socket.IO est un faux en mémoire avec de vraies rooms ; il accepte
 * les deux façons de faire (fetchSockets + disconnect, ou disconnectSockets).
 */
type Client = {
  id: string;
  userId: string;
  sessionId: string;
  rooms: Set<string>;
  connected: boolean;
};

class FakeIo {
  clients: Client[] = [];
  broken: Error | null = null;

  connect(id: string, userId: string, sessionId: string, ...rooms: string[]) {
    const c: Client = {
      id,
      userId,
      sessionId,
      rooms: new Set([id, userRoom(userId), ...rooms]),
      connected: true,
    };
    this.clients.push(c);
    return c;
  }

  private check() {
    if (this.broken) throw this.broken;
  }

  private kill(c: Client) {
    c.connected = false;
    c.rooms.clear();
  }

  private select(include: string[]) {
    const targets = () =>
      this.clients.filter(
        (c) =>
          c.connected &&
          (include.length === 0 || include.some((r) => c.rooms.has(r))),
      );
    const sel = {
      in: (r: string | string[]) =>
        this.select([...include, ...(Array.isArray(r) ? r : [r])]),
      to: (r: string | string[]) => sel.in(r),
      emit: () => {
        this.check();
        return true;
      },
      disconnectSockets: () => {
        this.check();
        targets().forEach((c) => this.kill(c));
      },
      fetchSockets: () => {
        this.check();
        return Promise.resolve(
          targets().map((c) => ({
            id: c.id,
            rooms: new Set(c.rooms),
            data: {
              user: {
                id: c.userId,
                role: 'USER',
                exp: 9e9,
                sessionId: c.sessionId,
              },
            },
            emit: () => true,
            leave: (r: string) => c.rooms.delete(r),
            disconnect: () => {
              this.check();
              this.kill(c);
            },
          })),
        );
      },
    };
    return sel;
  }

  in(r: string | string[]) {
    return this.select([]).in(r);
  }
  to(r: string | string[]) {
    return this.select([]).to(r);
  }
  disconnectSockets() {
    this.select([]).disconnectSockets();
  }
  fetchSockets() {
    return this.select([]).fetchSockets();
  }
}

describe('WebsocketsListener (user.deleted)', () => {
  let app: INestApplication;
  let emitter: EventEmitter2;
  let io: FakeIo;

  const userDeleted = (userId: string) =>
    emitter.emitAsync(DOMAIN_EVENTS.USER_DELETED, {
      userId,
      cancelledIds: [],
      expiredIds: [],
    });

  beforeEach(async () => {
    io = new FakeIo();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        WebsocketsListener,
        { provide: WebsocketsGateway, useValue: { server: io } },
        { provide: TablesService, useValue: {} },
        { provide: PrismaService, useValue: {} },
        { provide: WsStaffAccessService, useValue: {} },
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

  it("déconnecte tous les sockets de l'utilisateur, toutes sessions confondues", async () => {
    const phone = io.connect('s1', 'alice', 'sess-phone');
    const laptop = io.connect('s2', 'alice', 'sess-laptop', tableRoom('t-1'));
    const staff = io.connect(
      's3',
      'alice',
      'sess-laptop',
      casinoStaffRoom('c-1'),
    );

    await userDeleted('alice');

    expect([phone, laptop, staff].map((c) => c.connected)).toEqual([
      false,
      false,
      false,
    ]);
  });

  it('ne touche pas aux sockets des autres utilisateurs', async () => {
    io.connect('s1', 'alice', 'sess-a');
    const bob = io.connect('s2', 'bob', 'sess-b', tableRoom('t-1'));
    const bobStaff = io.connect('s3', 'bob', 'sess-b2', casinoStaffRoom('c-1'));
    const bobRooms = [...bob.rooms].sort();

    await userDeleted('alice');

    expect(bob.connected).toBe(true);
    expect(bobStaff.connected).toBe(true);
    expect([...bob.rooms].sort()).toEqual(bobRooms);
  });

  it("ne fait rien (et ne plante pas) si l'utilisateur n'a aucun socket", async () => {
    const bob = io.connect('s1', 'bob', 'sess-b');
    await expect(userDeleted('alice')).resolves.toBeDefined();
    expect(bob.connected).toBe(true);
  });

  it("une panne de l'adapter est loguée, jamais relancée", async () => {
    io.connect('s1', 'alice', 'sess-a');
    io.broken = new Error('adapter down');

    await expect(userDeleted('alice')).resolves.toBeDefined();
    expect(Logger.prototype.error).toHaveBeenCalled();
  });

  it("session.ended ne déconnecte toujours qu'UNE session (pas de régression)", async () => {
    const phone = io.connect('s1', 'alice', 'sess-phone');
    const laptop = io.connect('s2', 'alice', 'sess-laptop');

    await emitter.emitAsync(DOMAIN_EVENTS.SESSION_ENDED, {
      userId: 'alice',
      sessionId: 'sess-phone',
    });

    expect(phone.connected).toBe(false);
    expect(laptop.connected).toBe(true);
  });
});
