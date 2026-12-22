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
import { PrismaService } from '../../prisma/prisma.service';
import { TablesService } from '../../tables/tables.service';
import { DOMAIN_EVENTS } from '../../common/domain-events';
import { casinoStaffRoom, lobbyRoom, tableRoom } from '../utils/rooms';
import { UsersService } from '../../users/users.service';
import { CasinosAccessService } from '../../casinos/casinos-access.service';
import { WsStaffAccessService } from '../websockets.staff-access.service';
import { FakeIo, FakeClient, allReceived } from './fake-io';

/*
 * Issue 5, unit level: domain events -> what each socket RECEIVES.
 * Behaviour only: an in-memory Socket.IO with real room semantics (fake-io.ts)
 * and an in-memory table store with findById's rules. No assertion on which
 * methods the listener calls or in which order.
 *
 * Rules (from the plan):
 *  - table.changed -> every socket of the table room and of the casino staff
 *    room gets ONE `table:state` (once, even if in both rooms) with the table as
 *    READ FROM THE DB, parsed by tableSchema; nobody else gets anything;
 *  - table gone (missing, deleted, casino deleted) -> the same audience gets
 *    `table:removed { tableId }`, then nobody is left in the table room; staff
 *    stay in the staff room; nobody is disconnected;
 *  - row that breaks the contract -> nothing sent, error logged with the table id;
 *  - any other failure (DB down, adapter down) -> nothing thrown (E8), error
 *    logged, and NEVER reported to clients as "removed";
 *  - casino.day-reset -> every connected socket gets ONE `casino:day-reset`,
 *    no payload, whatever rooms it is in, even with the DB down;
 *  - TSK-101: every socket of the lobby room also gets ONE `lobby:table` (the
 *    same table as `table:state`, whatever its status) as a SEPARATE event, and
 *    never a `table:state`; table gone -> `lobby:table-removed { tableId }`, and
 *    the lobby keeps its sockets; sockets outside the lobby get no lobby event.
 */

const CASINO = '11111111-1111-4111-8111-111111111111';
const TABLE = '22222222-2222-4222-8222-222222222222';
const OTHER_CASINO = '33333333-3333-4333-8333-333333333333';
const OTHER_TABLE = '44444444-4444-4444-8444-444444444444';

type Row = Record<string, unknown> & { id: string; casinoId: string };

// A table as the DB returns it: more fields than the contract.
const dbTable = (over: Record<string, unknown> = {}): Row => ({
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
      reserved: false,
      deletedAt: null,
    },
    {
      id: 's2',
      tableId: TABLE,
      seatNumber: 2,
      status: 'FREE',
      // physically free but reserved today (TSK-99)
      reserved: true,
      deletedAt: null,
    },
  ],
  ...over,
});

// In-memory stand-in with findById's contract: the live table of THAT casino in
// a live casino, or NotFoundException; `down` simulates a DB failure.
class FakeTables {
  rows = new Map<string, Row>();
  deletedCasinos = new Set<string>();
  down: Error | null = null;
  put(row: Row) {
    this.rows.set(row.id, row);
  }
  remove(id: string) {
    this.rows.delete(id);
  }
  findById(casinoId: string, id: string): Promise<unknown> {
    if (this.down) return Promise.reject(this.down);
    const row = this.rows.get(id);
    if (
      !row ||
      row.casinoId !== casinoId ||
      row.deletedAt ||
      this.deletedCasinos.has(casinoId)
    )
      return Promise.reject(new NotFoundException(`Table ${id} not found`));
    return Promise.resolve(structuredClone(row));
  }
}

const logText = (spy: jest.SpiedFunction<Logger['error']>) =>
  JSON.stringify(spy.mock.calls, (_k, v: unknown) =>
    v instanceof Error ? v.message : v,
  );

// Prisma is read by reservations.changed / user.deleted only: ids of the casinos
// of the reservations (stats signal) and of their tables (table:state refresh).
type TableRef = { id: string; casinoId: string };
const prisma = {
  casino: { findMany: jest.fn<() => Promise<{ id: string }[]>>() },
  pokerTable: { findMany: jest.fn<(args: unknown) => Promise<TableRef[]>>() },
};

describe('WebsocketsListener (behaviour)', () => {
  let listener: WebsocketsListener;
  let io: FakeIo;
  let db: FakeTables;
  let logError: jest.SpiedFunction<Logger['error']>;
  let watcher: FakeClient; // table room only
  let staff: FakeClient; // staff room only
  let both: FakeClient; // table room AND staff room
  let otherWatcher: FakeClient; // another table's room
  let otherStaff: FakeClient; // another casino's staff room
  let idle: FakeClient; // in no room

  beforeEach(async () => {
    io = new FakeIo();
    watcher = io.connect('watcher', tableRoom(TABLE));
    staff = io.connect('staff', casinoStaffRoom(CASINO));
    both = io.connect('both', tableRoom(TABLE), casinoStaffRoom(CASINO));
    otherWatcher = io.connect('otherWatcher', tableRoom(OTHER_TABLE));
    otherStaff = io.connect('otherStaff', casinoStaffRoom(OTHER_CASINO));
    idle = io.connect('idle');
    db = new FakeTables();
    db.put(dbTable());
    db.put(dbTable({ id: OTHER_TABLE, casinoId: OTHER_CASINO, name: 'Other' }));
    prisma.casino.findMany.mockReset();
    prisma.pokerTable.findMany.mockReset();
    prisma.casino.findMany.mockResolvedValue([]);
    prisma.pokerTable.findMany.mockResolvedValue([]);
    logError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const moduleRef = await Test.createTestingModule({
      providers: [
        WebsocketsListener,
        WsStaffAccessService,
        { provide: UsersService, useValue: {} },
        { provide: CasinosAccessService, useValue: {} },
        { provide: WebsocketsGateway, useValue: { server: io } },
        { provide: TablesService, useValue: db },
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    listener = moduleRef.get(WebsocketsListener);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const changed = (casinoId = CASINO, tableId = TABLE) =>
    listener.onTableChanged({ casinoId, tableId });
  const audience = () => [watcher, staff, both];
  const bystanders = () => [otherWatcher, otherStaff, idle];
  const roomsOf = () =>
    io.clients.map((c) => `${c.id}:${[...c.rooms].sort().join(',')}`);

  // ===================================================== reservations.changed
  describe('reservations.changed', () => {
    // Signale au listener que deux réservations ont changé.
    const signal = () =>
      listener.onReservationsChanged({ reservationIds: ['r1', 'r2'] });

    it('the staff of the casino gets stats:changed { casinoId }, nobody else', async () => {
      prisma.casino.findMany.mockResolvedValue([{ id: CASINO }]);
      await signal();
      const message = { event: 'stats:changed', args: [{ casinoId: CASINO }] };
      for (const c of [staff, both]) expect(c.inbox).toEqual([message]);
      for (const c of [watcher, ...bystanders()]) expect(c.inbox).toEqual([]);
    });

    it('several casinos: each staff only gets its own', async () => {
      prisma.casino.findMany.mockResolvedValue([
        { id: CASINO },
        { id: OTHER_CASINO },
      ]);
      await signal();
      expect(staff.inbox.map((m) => m.args)).toEqual([[{ casinoId: CASINO }]]);
      expect(otherStaff.inbox.map((m) => m.args)).toEqual([
        [{ casinoId: OTHER_CASINO }],
      ]);
    });

    it('DB down: does not throw, nobody gets anything, error logged', async () => {
      prisma.casino.findMany.mockRejectedValue(new Error('db down'));
      await expect(signal()).resolves.toBeUndefined();
      expect(allReceived(io)).toEqual([]);
      expect(logError).toHaveBeenCalled();
    });
  });

  // ======================== reservations.changed / user.deleted -> table:state
  // TSK-99: a reservation change can flip a seat's `reserved`, so the tables of
  // those reservations get a fresh table:state (same path as table.changed).
  describe('reservations.changed, table refresh', () => {
    // Signale au listener que des réservations ont changé, r1 et r2 par défaut.
    const signal = (reservationIds = ['r1', 'r2']) =>
      listener.onReservationsChanged({ reservationIds });
    // Récupère les états de table reçus par un client.
    const tableStates = (c: FakeClient) =>
      c.got('table:state').map(([t]) => t as { id: string });

    it('the table of the reservations: its room and its staff get ONE table:state', async () => {
      prisma.pokerTable.findMany.mockResolvedValue([
        { id: TABLE, casinoId: CASINO },
      ]);
      await signal();
      for (const c of audience()) {
        expect(tableStates(c).map((t) => t.id)).toEqual([TABLE]);
      }
      for (const c of bystanders()) expect(c.got('table:state')).toEqual([]);
    });

    it('the table:state carries reserved, as findById returns it', async () => {
      prisma.pokerTable.findMany.mockResolvedValue([
        { id: TABLE, casinoId: CASINO },
      ]);
      await signal();
      expect(watcher.got('table:state')[0][0]).toStrictEqual(
        tableSchema.parse(dbTable()),
      );
      expect(
        (watcher.got('table:state')[0][0] as { seats: unknown[] }).seats,
      ).toEqual([
        expect.objectContaining({ id: 's1', reserved: false }),
        expect.objectContaining({ id: 's2', reserved: true }),
      ]);
    });

    it('tables of two casinos: each audience gets only its own table', async () => {
      prisma.pokerTable.findMany.mockResolvedValue([
        { id: TABLE, casinoId: CASINO },
        { id: OTHER_TABLE, casinoId: OTHER_CASINO },
      ]);
      await signal();
      expect(tableStates(watcher).map((t) => t.id)).toEqual([TABLE]);
      expect(tableStates(staff).map((t) => t.id)).toEqual([TABLE]);
      expect(tableStates(otherWatcher).map((t) => t.id)).toEqual([OTHER_TABLE]);
      expect(tableStates(otherStaff).map((t) => t.id)).toEqual([OTHER_TABLE]);
      expect(idle.inbox).toEqual([]);
    });

    it('one query for all the reservations, deleted tables and casinos left out', async () => {
      await signal(['r1', 'r2']);
      expect(prisma.pokerTable.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.pokerTable.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            deletedAt: null,
            casino: { deletedAt: null },
            seats: {
              some: { reservations: { some: { id: { in: ['r1', 'r2'] } } } },
            },
          }),
        }),
      );
    });

    it('no reservation id: no table query, nobody gets a table:state', async () => {
      await signal([]);
      expect(prisma.pokerTable.findMany).not.toHaveBeenCalled();
      expect(allReceived(io).filter((m) => m.event === 'table:state')).toEqual(
        [],
      );
    });

    it('the stats signal still goes out along with the table:state', async () => {
      prisma.casino.findMany.mockResolvedValue([{ id: CASINO }]);
      prisma.pokerTable.findMany.mockResolvedValue([
        { id: TABLE, casinoId: CASINO },
      ]);
      await signal();
      expect(staff.inbox.map((m) => m.event).sort()).toEqual([
        'stats:changed',
        'table:state',
      ]);
    });

    it('table query down: does not throw, no table:state, error logged; stats still sent', async () => {
      prisma.casino.findMany.mockResolvedValue([{ id: CASINO }]);
      prisma.pokerTable.findMany.mockRejectedValue(new Error('db down'));
      await expect(signal()).resolves.toBeUndefined();
      expect(allReceived(io).filter((m) => m.event === 'table:state')).toEqual(
        [],
      );
      expect(staff.got('stats:changed')).toEqual([[{ casinoId: CASINO }]]);
      expect(logError).toHaveBeenCalled();
    });

    it('stats query down: the table:state still goes out', async () => {
      prisma.casino.findMany.mockRejectedValue(new Error('db down'));
      prisma.pokerTable.findMany.mockResolvedValue([
        { id: TABLE, casinoId: CASINO },
      ]);
      await expect(signal()).resolves.toBeUndefined();
      expect(tableStates(watcher).map((t) => t.id)).toEqual([TABLE]);
    });
  });

  describe('user.deleted, table refresh', () => {
    // Signale au listener la suppression d'un compte, avec ses réservations
    // annulées et expirées.
    const deleted = (cancelledIds: string[], expiredIds: string[]) =>
      listener.onUserDeleted({
        userId: 'gone-user',
        cancelledIds,
        expiredIds,
        email: 'gone@example.test',
        at: new Date(),
        language: 'en',
      });

    it('the tables of the cancelled AND expired reservations get a table:state', async () => {
      prisma.pokerTable.findMany.mockResolvedValue([
        { id: TABLE, casinoId: CASINO },
      ]);
      await deleted(['c1'], ['e1']);
      expect(prisma.pokerTable.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            seats: {
              some: { reservations: { some: { id: { in: ['c1', 'e1'] } } } },
            },
          }),
        }),
      );
      for (const c of audience()) {
        expect(c.got('table:state')).toHaveLength(1);
      }
    });

    it('no reservation to cancel: no table query', async () => {
      await deleted([], []);
      expect(prisma.pokerTable.findMany).not.toHaveBeenCalled();
    });
  });

  // ============================================================ table.changed
  describe('table.changed, table found', () => {
    it('the table room and the staff room each get exactly ONE table:state', async () => {
      await changed();
      for (const c of audience()) {
        expect(c.inbox.map((m) => m.event)).toEqual(['table:state']);
      }
    });

    it('a socket in BOTH rooms gets it once, not twice', async () => {
      await changed();
      expect(both.got('table:state')).toHaveLength(1);
    });

    it('bystanders get nothing: other table, other casino staff, no room', async () => {
      await changed();
      for (const c of bystanders()) expect(c.inbox).toEqual([]);
    });

    it('the payload is exactly the contract: DB-only fields stripped', async () => {
      await changed();
      const [args] = watcher.got('table:state');
      expect(args).toHaveLength(1);
      expect(args[0]).toStrictEqual(tableSchema.parse(dbTable()));
    });

    it('money and blinds are part of it (everyone may read them)', async () => {
      db.put(dbTable({ moneyOnTable: 4242, bigBlind: 50 }));
      await changed();
      expect(watcher.got('table:state')[0][0]).toMatchObject({
        moneyOnTable: 4242,
        bigBlind: 50,
      });
    });

    it('sends what the DB says NOW, not anything carried by the event', async () => {
      db.put(dbTable({ status: 'PAUSED' }));
      await listener.onTableChanged({
        casinoId: CASINO,
        tableId: TABLE,
        status: 'OPEN',
        moneyOnTable: 1,
      } as never);
      expect(watcher.got('table:state')[0][0]).toMatchObject({
        status: 'PAUSED',
        moneyOnTable: 1500,
      });
    });

    it('every socket keeps its rooms and stays connected', async () => {
      const before = roomsOf();
      await changed();
      expect(roomsOf()).toEqual(before);
      expect(io.clients.every((c) => c.connected)).toBe(true);
    });

    it('two tables of two casinos: each audience gets only its own table', async () => {
      await changed(CASINO, TABLE);
      await changed(OTHER_CASINO, OTHER_TABLE);
      expect(watcher.got('table:state').map((a) => a[0])).toMatchObject([
        { id: TABLE },
      ]);
      expect(otherWatcher.got('table:state').map((a) => a[0])).toMatchObject([
        { id: OTHER_TABLE },
      ]);
      expect(otherStaff.got('table:state').map((a) => a[0])).toMatchObject([
        { id: OTHER_TABLE },
      ]);
      expect(idle.inbox).toEqual([]);
    });
  });

  describe('table.changed, table gone', () => {
    const gone: [string, () => void][] = [
      ['deleted', () => db.put(dbTable({ deletedAt: new Date() }))],
      ['missing', () => db.remove(TABLE)],
      ['casino deleted', () => db.deletedCasinos.add(CASINO)],
    ];

    it.each(gone)(
      '%s -> the audience gets exactly table:removed { tableId }',
      async (_l, setup) => {
        setup();
        await changed();
        for (const c of audience()) {
          expect(c.inbox).toEqual([
            { event: 'table:removed', args: [{ tableId: TABLE }] },
          ]);
        }
      },
    );

    it.each(gone)('%s -> bystanders get nothing', async (_l, setup) => {
      setup();
      await changed();
      for (const c of bystanders()) expect(c.inbox).toEqual([]);
    });

    it.each(gone)(
      '%s -> afterwards nobody is in the table room',
      async (_l, setup) => {
        setup();
        await changed();
        await expect(io.in(tableRoom(TABLE)).fetchSockets()).resolves.toEqual(
          [],
        );
      },
    );

    it('staff stay in the staff room (they keep following the casino)', async () => {
      db.remove(TABLE);
      await changed();
      expect(staff.rooms.has(casinoStaffRoom(CASINO))).toBe(true);
      expect(both.rooms.has(casinoStaffRoom(CASINO))).toBe(true);
      expect(both.rooms.has(tableRoom(TABLE))).toBe(false);
    });

    it('other rooms are untouched and nobody is disconnected', async () => {
      db.remove(TABLE);
      await changed();
      expect(otherWatcher.rooms.has(tableRoom(OTHER_TABLE))).toBe(true);
      expect(otherStaff.rooms.has(casinoStaffRoom(OTHER_CASINO))).toBe(true);
      expect(io.clients.every((c) => c.connected)).toBe(true);
    });

    it('the watchers are told BEFORE being taken out (they did receive it)', async () => {
      db.remove(TABLE);
      await changed();
      expect(watcher.got('table:removed')).toHaveLength(1);
      expect(watcher.rooms.has(tableRoom(TABLE))).toBe(false);
    });

    it('never a table:state for a table that is gone', async () => {
      db.remove(TABLE);
      await changed();
      expect(allReceived(io).map((m) => m.event)).not.toContain('table:state');
    });

    it('a removed table is not an error: nothing logged at error level', async () => {
      db.remove(TABLE);
      await changed();
      expect(logError).not.toHaveBeenCalled();
    });
  });

  describe('table.changed, failures (E8: logged, never thrown)', () => {
    it('DB down: resolves, NOBODY gets anything (above all not "removed"), rooms intact', async () => {
      db.down = new Error('connection refused');
      const before = roomsOf();
      await expect(changed()).resolves.toBeUndefined();
      expect(allReceived(io)).toEqual([]);
      expect(roomsOf()).toEqual(before);
    });

    it('DB down: an error is logged naming the table', async () => {
      db.down = new Error('connection refused');
      await changed();
      expect(logError).toHaveBeenCalled();
      expect(logText(logError)).toContain(TABLE);
    });

    it.each([
      ['money is a string', { moneyOnTable: 'a lot' }],
      ['unknown table status', { status: 'BROKEN' }],
      [
        'seat with an unknown status',
        {
          seats: [
            { id: 's1', seatNumber: 1, status: 'RESERVED', reserved: false },
          ],
        },
      ],
      [
        'seat without reserved',
        { seats: [{ id: 's1', seatNumber: 1, status: 'FREE' }] },
      ],
    ])(
      'row breaks the contract (%s): nobody gets anything, error logged with the table id',
      async (_l, over) => {
        db.put(dbTable(over));
        await expect(changed()).resolves.toBeUndefined();
        expect(allReceived(io)).toEqual([]);
        expect(logError).toHaveBeenCalled();
        expect(logText(logError)).toContain(TABLE);
      },
    );

    it('adapter down while sending a state: resolves, error logged', async () => {
      io.breakWith(new Error('adapter down'));
      await expect(changed()).resolves.toBeUndefined();
      expect(logError).toHaveBeenCalled();
    });

    it('adapter down while removing: resolves, error logged', async () => {
      db.remove(TABLE);
      io.breakWith(new Error('adapter down'));
      await expect(changed()).resolves.toBeUndefined();
      expect(logError).toHaveBeenCalled();
    });

    it('after a failure, the next change is delivered normally', async () => {
      db.down = new Error('connection refused');
      await changed();
      db.down = null;
      await changed();
      expect(watcher.got('table:state')).toHaveLength(1);
    });
  });

  // ================================================================ TSK-101 lobby
  describe('lobby (TSK-101)', () => {
    let lobbyOnly: FakeClient; // lobby room only (a player on the lobby page)
    let lobbyWatcher: FakeClient; // lobby AND this table's room
    let lobbyStaff: FakeClient; // lobby AND this casino's staff room
    beforeEach(() => {
      lobbyOnly = io.connect('lobbyOnly', lobbyRoom());
      lobbyWatcher = io.connect('lobbyWatcher', lobbyRoom(), tableRoom(TABLE));
      lobbyStaff = io.connect(
        'lobbyStaff',
        lobbyRoom(),
        casinoStaffRoom(CASINO),
      );
    });
    const lobby = () => [lobbyOnly, lobbyWatcher, lobbyStaff];
    const notInLobby = () => [...audience(), ...bystanders()];
    const removed = {
      event: 'lobby:table-removed',
      args: [{ tableId: TABLE }],
    };

    it('table found: every lobby socket gets ONE lobby:table, the table as read from the DB', async () => {
      await changed();
      for (const c of lobby()) {
        expect(c.got('lobby:table')).toEqual([[tableSchema.parse(dbTable())]]);
      }
    });

    it('a socket in the lobby only never gets table:state', async () => {
      await changed();
      expect(lobbyOnly.inbox.map((m) => m.event)).toEqual(['lobby:table']);
    });

    it('lobby + table room, lobby + staff room: ONE table:state AND ONE lobby:table each', async () => {
      await changed();
      for (const c of [lobbyWatcher, lobbyStaff]) {
        expect(c.inbox.map((m) => m.event).sort()).toEqual([
          'lobby:table',
          'table:state',
        ]);
      }
    });

    it('lobby:table and table:state carry the same table', async () => {
      await changed();
      expect(lobbyWatcher.got('lobby:table')).toEqual(
        lobbyWatcher.got('table:state'),
      );
    });

    it('sockets outside the lobby get no lobby event (the room is used, not a broadcast)', async () => {
      await changed();
      for (const c of notInLobby()) {
        expect(c.inbox.filter((m) => m.event.startsWith('lobby:'))).toEqual([]);
      }
    });

    it('a PAUSED table is still sent, with its status (the front filters)', async () => {
      db.put(dbTable({ status: 'PAUSED' }));
      await changed();
      const [[table]] = lobbyOnly.got('lobby:table');
      expect(table).toMatchObject({ id: TABLE, status: 'PAUSED' });
    });

    it('reserved is carried (free seats = FREE and not reserved)', async () => {
      await changed();
      const [[table]] = lobbyOnly.got('lobby:table') as [
        [{ seats: unknown[] }],
      ];
      expect(table.seats).toEqual([
        expect.objectContaining({
          id: 's1',
          status: 'OCCUPIED',
          reserved: false,
        }),
        expect.objectContaining({ id: 's2', status: 'FREE', reserved: true }),
      ]);
    });

    it('reservations.changed: the refreshed table reaches the lobby too', async () => {
      prisma.pokerTable.findMany.mockResolvedValue([
        { id: TABLE, casinoId: CASINO },
      ]);
      await listener.onReservationsChanged({ reservationIds: ['r1'] });
      expect(lobbyOnly.got('lobby:table')).toEqual([
        [tableSchema.parse(dbTable())],
      ]);
    });

    const gone: [string, () => void][] = [
      ['deleted', () => db.put(dbTable({ deletedAt: new Date() }))],
      ['missing', () => db.remove(TABLE)],
      ['casino deleted', () => db.deletedCasinos.add(CASINO)],
    ];

    it.each(gone)(
      '%s -> a lobby-only socket gets exactly lobby:table-removed { tableId }',
      async (_l, setup) => {
        setup();
        await changed();
        expect(lobbyOnly.inbox).toEqual([removed]);
      },
    );

    it.each(gone)(
      '%s -> a watcher in the lobby gets table:removed AND lobby:table-removed, once each',
      async (_l, setup) => {
        setup();
        await changed();
        expect(lobbyWatcher.inbox.map((m) => m.event).sort()).toEqual([
          'lobby:table-removed',
          'table:removed',
        ]);
      },
    );

    it.each(gone)(
      '%s -> sockets outside the lobby get no lobby:table-removed',
      async (_l, setup) => {
        setup();
        await changed();
        for (const c of notInLobby()) {
          expect(c.got('lobby:table-removed')).toEqual([]);
        }
      },
    );

    it('table gone: the lobby keeps its sockets (only the table room is emptied)', async () => {
      db.remove(TABLE);
      await changed();
      for (const c of lobby()) expect(c.rooms.has(lobbyRoom())).toBe(true);
      expect(lobbyWatcher.rooms.has(tableRoom(TABLE))).toBe(false);
    });

    it('DB down: the lobby gets nothing, above all not lobby:table-removed', async () => {
      db.down = new Error('connection refused');
      await changed();
      for (const c of lobby()) expect(c.inbox).toEqual([]);
    });

    it('a row that breaks the contract: the lobby gets nothing', async () => {
      db.put(dbTable({ status: 'NOT_A_STATUS' }));
      await changed();
      for (const c of lobby()) expect(c.inbox).toEqual([]);
    });
  });

  // ========================================================= casino.day-reset
  describe('casino.day-reset', () => {
    // onDayReset may be sync or async: await whatever it returns.
    const reset = () => Promise.resolve(listener.onDayReset() as unknown);

    it('every connected socket gets ONE casino:day-reset with no payload, whatever its rooms', async () => {
      await reset();
      for (const c of io.clients) {
        expect(c.inbox).toEqual([{ event: 'casino:day-reset', args: [] }]);
      }
    });

    it('works even with the DB down (it has nothing to read)', async () => {
      db.down = new Error('connection refused');
      await reset();
      expect(idle.got('casino:day-reset')).toHaveLength(1);
    });

    it('nobody changes rooms', async () => {
      const before = roomsOf();
      await reset();
      expect(roomsOf()).toEqual(before);
    });

    it('adapter down: does not throw, error logged', async () => {
      io.breakWith(new Error('adapter down'));
      await expect(reset()).resolves.not.toThrow();
      expect(logError).toHaveBeenCalled();
    });
  });
});

// ============================================================ wiring
// The listener is only useful if Nest binds it to the RIGHT event names: the real
// EventEmitter2 is used, and only what sockets receive is checked.
describe('WebsocketsListener wiring (@OnEvent)', () => {
  let emitter: EventEmitter2;
  let io: FakeIo;
  let db: FakeTables;
  let close: () => Promise<void>;

  beforeEach(async () => {
    io = new FakeIo();
    db = new FakeTables();
    db.put(dbTable());
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        WebsocketsListener,
        WsStaffAccessService,
        // issue 7 dependencies, unused by the table events tested here
        { provide: UsersService, useValue: {} },
        { provide: CasinosAccessService, useValue: {} },
        { provide: WebsocketsGateway, useValue: { server: io } },
        { provide: TablesService, useValue: db },
        { provide: PrismaService, useValue: prisma },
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

  it('table.changed reaches the sockets', async () => {
    const w = io.connect('w', tableRoom(TABLE));
    await emitter.emitAsync(DOMAIN_EVENTS.TABLE_CHANGED, {
      casinoId: CASINO,
      tableId: TABLE,
    });
    expect(w.inbox.map((m) => m.event)).toEqual(['table:state']);
  });

  it('casino.day-reset reaches the sockets', async () => {
    const idle = io.connect('idle');
    await emitter.emitAsync(DOMAIN_EVENTS.CASINO_DAY_RESET);
    expect(idle.inbox.map((m) => m.event)).toEqual(['casino:day-reset']);
  });

  it("a failing listener never makes the emitter (Fred's service) throw", async () => {
    db.down = new Error('db down');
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

  it('an unrelated event reaches nobody', async () => {
    const w = io.connect('w', tableRoom(TABLE));
    await emitter.emitAsync('table.created', {
      casinoId: CASINO,
      tableId: TABLE,
    });
    expect(w.inbox).toEqual([]);
  });
});
