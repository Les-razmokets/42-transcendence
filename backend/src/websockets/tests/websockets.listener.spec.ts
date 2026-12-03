import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { Logger, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { tableSchema } from '@transcendence/shared';
import { WebsocketsListener } from '../websockets.listener';
import { WebsocketsGateway } from '../websockets.gateway';
import { TablesService } from '../../tables/tables.service';
import { DOMAIN_EVENTS } from '../../common/domain-events';
import { casinoStaffRoom, tableRoom } from '../utils/rooms';
import { UsersService } from '../../users/users.service';
import { CasinosAccessService } from '../../casinos/casinos-access.service';

/*
 * Issue 5, unit level: the listener that turns domain events into socket messages.
 * Written from the plan's rules, not from the listener's code:
 *
 *  - table.changed  -> re-read the table, parse it with tableSchema, ONE emit of
 *    `table:state` to the table room AND the casino staff room (one emit, so a
 *    socket in both rooms gets it once);
 *  - table gone (missing, deleted, wrong casino, casino deleted: findById throws
 *    NotFoundException) -> `table:removed { tableId }` to both rooms, THEN the
 *    table room is emptied (emit first, or nobody hears it);
 *  - parse fails -> logged at error level with the table id, nothing sent;
 *  - any other failure (DB down, socket layer) -> logged, never thrown (E8), and
 *    NEVER reported to clients as "removed";
 *  - casino.day-reset -> `casino:day-reset`, no payload, to EVERY socket.
 *
 * The Socket.IO server is a fake that records every call in order.
 */

const CASINO = '11111111-1111-4111-8111-111111111111';
const TABLE = '22222222-2222-4222-8222-222222222222';
const OTHER_CASINO = '33333333-3333-4333-8333-333333333333';
const OTHER_TABLE = '44444444-4444-4444-8444-444444444444';

type Call =
  | { kind: 'emit'; rooms: string[]; event: string; args: unknown[] }
  | { kind: 'leave'; from: string[]; room: string };

// Fake server: `to()` / `in()` chains accumulate rooms; `emit` with no room = everyone.
const makeServer = (calls: Call[]) => {
  const chain = (rooms: string[]) => ({
    to: (room: string) => chain([...rooms, room]),
    in: (room: string) => chain([...rooms, room]),
    emit: (event: string, ...args: unknown[]) => {
      calls.push({ kind: 'emit', rooms, event, args });
      return true;
    },
    socketsLeave: (room: string) => {
      calls.push({ kind: 'leave', from: rooms, room });
    },
  });
  return chain([]);
};

// A table as the DB returns it: more fields than the contract.
const dbTable = (over: Record<string, unknown> = {}) => ({
  id: TABLE,
  casinoId: CASINO,
  name: 'Table 1',
  variant: 'TEXAS_HOLDEM',
  smallBlind: 1,
  bigBlind: 2,
  maxSeats: 2,
  status: 'OPEN',
  moneyOnTable: 1500,
  moneyUpdatedAt: new Date('2026-11-30T20:00:00Z'),
  createdAt: new Date('2026-11-01T10:00:00Z'),
  updatedAt: new Date('2026-11-30T20:00:00Z'),
  deletedAt: null,
  seats: [
    {
      id: 's1',
      tableId: TABLE,
      seatNumber: 1,
      status: 'OCCUPIED',
      deletedAt: null,
    },
    {
      id: 's2',
      tableId: TABLE,
      seatNumber: 2,
      status: 'FREE',
      deletedAt: null,
    },
  ],
  ...over,
});

const emits = (calls: Call[]) =>
  calls.filter((c): c is Extract<Call, { kind: 'emit' }> => c.kind === 'emit');
const leaves = (calls: Call[]) =>
  calls.filter(
    (c): c is Extract<Call, { kind: 'leave' }> => c.kind === 'leave',
  );
const sorted = (rooms: string[]) => [...rooms].sort();

describe('WebsocketsListener (unit)', () => {
  let listener: WebsocketsListener;
  let calls: Call[];
  let server: ReturnType<typeof makeServer>;
  let findById: jest.Mock<(casinoId: string, id: string) => Promise<unknown>>;
  let logError: jest.SpiedFunction<Logger['error']>;

  beforeEach(async () => {
    calls = [];
    server = makeServer(calls);
    findById = jest.fn<(casinoId: string, id: string) => Promise<unknown>>();
    logError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const moduleRef = await Test.createTestingModule({
      providers: [
        WebsocketsListener,
        { provide: WebsocketsGateway, useValue: { server } },
        { provide: TablesService, useValue: { findById } },
        // issue 7 dependencies, unused by the table events tested here
        { provide: UsersService, useValue: {} },
        { provide: CasinosAccessService, useValue: {} },
      ],
    }).compile();
    listener = moduleRef.get(WebsocketsListener);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const changed = (casinoId = CASINO, tableId = TABLE) =>
    listener.onTableChanged({ casinoId, tableId });

  // ============================================================ table.changed
  describe('table.changed, table found', () => {
    it('re-reads THE table of the event (casino and table ids)', async () => {
      findById.mockResolvedValue(dbTable());
      await changed();
      expect(findById).toHaveBeenCalledTimes(1);
      expect(findById).toHaveBeenCalledWith(CASINO, TABLE);
    });

    it('sends ONE table:state, to exactly the table room and the staff room', async () => {
      findById.mockResolvedValue(dbTable());
      await changed();
      const sent = emits(calls);
      expect(sent).toHaveLength(1);
      expect(sent[0].event).toBe('table:state');
      expect(sorted(sent[0].rooms)).toEqual(
        sorted([tableRoom(TABLE), casinoStaffRoom(CASINO)]),
      );
    });

    it('never broadcasts a table state to everyone (no room = every socket)', async () => {
      findById.mockResolvedValue(dbTable());
      await changed();
      for (const e of emits(calls)) expect(e.rooms.length).toBeGreaterThan(0);
    });

    it('the payload is exactly the contract: DB-only fields are stripped', async () => {
      findById.mockResolvedValue(dbTable());
      await changed();
      const [payload, ...rest] = emits(calls)[0].args;
      expect(rest).toHaveLength(0);
      expect(payload).toStrictEqual(tableSchema.parse(dbTable()));
      const p = payload as Record<string, unknown>;
      for (const k of ['createdAt', 'updatedAt', 'deletedAt'])
        expect(p).not.toHaveProperty(k);
      const seats = p.seats as Record<string, unknown>[];
      for (const s of seats) {
        expect(s).not.toHaveProperty('tableId');
        expect(s).not.toHaveProperty('deletedAt');
      }
    });

    it('money is part of the public state (everyone may read it)', async () => {
      findById.mockResolvedValue(dbTable({ moneyOnTable: 4242 }));
      await changed();
      expect(emits(calls)[0].args[0]).toMatchObject({ moneyOnTable: 4242 });
    });

    it('sends the state READ FROM THE DB, not anything carried by the event', async () => {
      findById.mockResolvedValue(dbTable({ status: 'PAUSED' }));
      await listener.onTableChanged({
        casinoId: CASINO,
        tableId: TABLE,
        status: 'OPEN',
        moneyOnTable: 1,
      } as never);
      expect(emits(calls)[0].args[0]).toMatchObject({
        status: 'PAUSED',
        moneyOnTable: 1500,
      });
    });

    it('does not take anyone out of any room', async () => {
      findById.mockResolvedValue(dbTable());
      await changed();
      expect(leaves(calls)).toHaveLength(0);
    });

    it('two tables of two casinos: each message goes to its own rooms only', async () => {
      findById.mockImplementation(async (casinoId, id) =>
        dbTable({ id, casinoId }),
      );
      await changed(CASINO, TABLE);
      await changed(OTHER_CASINO, OTHER_TABLE);
      const [a, b] = emits(calls);
      expect(sorted(a.rooms)).toEqual(
        sorted([tableRoom(TABLE), casinoStaffRoom(CASINO)]),
      );
      expect(sorted(b.rooms)).toEqual(
        sorted([tableRoom(OTHER_TABLE), casinoStaffRoom(OTHER_CASINO)]),
      );
      expect(a.args[0]).toMatchObject({ id: TABLE });
      expect(b.args[0]).toMatchObject({ id: OTHER_TABLE });
    });
  });

  describe('table.changed, table gone (NotFoundException)', () => {
    beforeEach(() => {
      findById.mockRejectedValue(new NotFoundException('gone'));
    });

    it('sends table:removed { tableId } (nothing else) to the table room and the staff room', async () => {
      await changed();
      const sent = emits(calls);
      expect(sent).toHaveLength(1);
      expect(sent[0].event).toBe('table:removed');
      expect(sent[0].args).toStrictEqual([{ tableId: TABLE }]);
      expect(sorted(sent[0].rooms)).toEqual(
        sorted([tableRoom(TABLE), casinoStaffRoom(CASINO)]),
      );
    });

    it('never sends a table:state for a table that is gone', async () => {
      await changed();
      expect(emits(calls).map((e) => e.event)).not.toContain('table:state');
    });

    it('empties the table room, and only the table room', async () => {
      await changed();
      const l = leaves(calls);
      expect(l).toHaveLength(1);
      expect(l[0].room).toBe(tableRoom(TABLE));
      expect(l[0].from).toEqual([tableRoom(TABLE)]);
    });

    it('the staff room is NOT emptied (staff keep following the casino)', async () => {
      await changed();
      for (const l of leaves(calls)) {
        expect(l.room).not.toBe(casinoStaffRoom(CASINO));
        expect(l.from).not.toContain(casinoStaffRoom(CASINO));
      }
    });

    it('tells the sockets BEFORE taking them out of the room', async () => {
      await changed();
      const iEmit = calls.findIndex((c) => c.kind === 'emit');
      const iLeave = calls.findIndex((c) => c.kind === 'leave');
      expect(iEmit).toBeGreaterThanOrEqual(0);
      expect(iLeave).toBeGreaterThan(iEmit);
    });

    it('a removed table is not an error: nothing logged at error level', async () => {
      await changed();
      expect(logError).not.toHaveBeenCalled();
    });
  });

  describe('table.changed, failures (E8: logged, never thrown)', () => {
    it('DB down: resolves, logs an error, and sends NOTHING (above all not "removed")', async () => {
      findById.mockRejectedValue(new Error('connection refused'));
      await expect(changed()).resolves.toBeUndefined();
      expect(calls).toHaveLength(0);
      expect(logError).toHaveBeenCalled();
    });

    it('the error log names the table, so we can find which one failed', async () => {
      findById.mockRejectedValue(new Error('connection refused'));
      await changed();
      const logged = JSON.stringify(logError.mock.calls, (_k, v: unknown) =>
        v instanceof Error ? v.message : v,
      );
      expect(logged).toContain(TABLE);
    });

    it('DB row that breaks the contract: nothing sent, error logged with the table id', async () => {
      findById.mockResolvedValue(dbTable({ moneyOnTable: 'a lot' }));
      await expect(changed()).resolves.toBeUndefined();
      expect(emits(calls)).toHaveLength(0);
      expect(logError).toHaveBeenCalled();
      expect(JSON.stringify(logError.mock.calls)).toContain(TABLE);
    });

    it('a seat that breaks the contract also blocks the whole message', async () => {
      findById.mockResolvedValue(
        dbTable({
          seats: [{ id: 's1', seatNumber: 1, status: 'RESERVED' }],
        }),
      );
      await changed();
      expect(emits(calls)).toHaveLength(0);
      expect(logError).toHaveBeenCalled();
    });

    it('the socket layer throws on emit: resolves, error logged', async () => {
      findById.mockResolvedValue(dbTable());
      (server as unknown as Record<string, unknown>).to = () => {
        throw new Error('adapter down');
      };
      await expect(changed()).resolves.toBeUndefined();
      expect(logError).toHaveBeenCalled();
    });

    it('the socket layer throws while removing: resolves, error logged', async () => {
      findById.mockRejectedValue(new NotFoundException());
      (server as unknown as Record<string, unknown>).to = () => {
        throw new Error('adapter down');
      };
      await expect(changed()).resolves.toBeUndefined();
      expect(logError).toHaveBeenCalled();
    });
  });

  // ========================================================= casino.day-reset
  describe('casino.day-reset', () => {
    it('one casino:day-reset, with NO payload, to every socket (no room)', async () => {
      listener.onDayReset();
      const sent = emits(calls);
      expect(sent).toHaveLength(1);
      expect(sent[0].event).toBe('casino:day-reset');
      expect(sent[0].args).toHaveLength(0);
      expect(sent[0].rooms).toEqual([]);
    });

    it('does not read the DB nor empty any room', async () => {
      listener.onDayReset();
      expect(findById).not.toHaveBeenCalled();
      expect(leaves(calls)).toHaveLength(0);
    });

    it('the socket layer throws: does not throw, error logged', async () => {
      (server as unknown as Record<string, unknown>).emit = () => {
        throw new Error('adapter down');
      };
      expect(() => listener.onDayReset()).not.toThrow();
      expect(logError).toHaveBeenCalled();
    });
  });
});

// ============================================================ wiring
// The listener is only useful if Nest binds it to the RIGHT event names. Here the
// real EventEmitter2 is used: if the decorator names drift from DOMAIN_EVENTS,
// these fail.
describe('WebsocketsListener wiring (@OnEvent)', () => {
  let emitter: EventEmitter2;
  let calls: Call[];
  let findById: jest.Mock<(casinoId: string, id: string) => Promise<unknown>>;
  let close: () => Promise<void>;

  beforeEach(async () => {
    calls = [];
    findById = jest.fn<(casinoId: string, id: string) => Promise<unknown>>();
    findById.mockResolvedValue(dbTable());
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        WebsocketsListener,
        { provide: WebsocketsGateway, useValue: { server: makeServer(calls) } },
        { provide: TablesService, useValue: { findById } },
        // issue 7 dependencies, unused by the table events tested here
        { provide: UsersService, useValue: {} },
        { provide: CasinosAccessService, useValue: {} },
      ],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    emitter = app.get(EventEmitter2);
    close = () => app.close();
  });

  afterEach(async () => {
    await close();
    jest.restoreAllMocks();
  });

  it('table.changed reaches the listener', async () => {
    await emitter.emitAsync(DOMAIN_EVENTS.TABLE_CHANGED, {
      casinoId: CASINO,
      tableId: TABLE,
    });
    expect(findById).toHaveBeenCalledWith(CASINO, TABLE);
    expect(emits(calls).map((e) => e.event)).toEqual(['table:state']);
  });

  it('casino.day-reset reaches the listener', async () => {
    await emitter.emitAsync(DOMAIN_EVENTS.CASINO_DAY_RESET);
    expect(emits(calls).map((e) => e.event)).toEqual(['casino:day-reset']);
  });

  it("a failing listener does not make emit() throw for the emitter (Fred's service)", async () => {
    findById.mockRejectedValue(new Error('db down'));
    await expect(
      emitter.emitAsync(DOMAIN_EVENTS.TABLE_CHANGED, {
        casinoId: CASINO,
        tableId: TABLE,
      }),
    ).resolves.toBeDefined();
    expect(() =>
      emitter.emit(DOMAIN_EVENTS.TABLE_CHANGED, {
        casinoId: CASINO,
        tableId: TABLE,
      }),
    ).not.toThrow();
  });

  it('an unrelated event does nothing', async () => {
    await emitter.emitAsync('table.created', {
      casinoId: CASINO,
      tableId: TABLE,
    });
    expect(calls).toHaveLength(0);
    expect(findById).not.toHaveBeenCalled();
  });
});
