import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import {
  ArgumentMetadata,
  BadRequestException,
  Logger,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MESSAGE_METADATA } from '@nestjs/websockets/constants';
import {
  WS_EVENTS,
  tableJoinAckSchema,
  tableSchema,
} from '@transcendence/shared';
import { WebsocketsGateway } from '../websockets.gateway';
import { WebSocketsException } from '../utils/websockets.exception';
import { TableJoinDto } from '../dto/websockets.dto';
import { SessionService } from '../../auth/session.service';
import { TablesService } from '../../tables/tables.service';
import type { WsStaffAccessService } from '../websockets.staff-access.service';
import type { AppSocket } from '../utils/websockets.types';

/*
 * Challenge tests for `table:join` (issue 3 rules + issue 6 snapshot), written
 * from the RULES, not from the handler:
 *  - access: TablesService.findById(casinoId, tableId) is the single check AND
 *    the snapshot source; NotFoundException (missing, deleted, wrong casino,
 *    casino deleted) -> NOT_FOUND, identical for the client, reason in the log
 *    naming the table and the casino (the filter never logs the payload);
 *  - JOIN FIRST, THEN READ (F2): a change in between is never lost;
 *  - success -> exactly { ok: true, snapshot }, snapshot = tableSchema.parse(row):
 *    same contract as table:state, DB-only fields stripped (F5);
 *  - ANY failure after the join (not found, DB down, broken row) -> the socket
 *    LEAVES the room, even if an earlier join had succeeded: ok:false always
 *    means "not in the room" (F4);
 *  - DB down / broken row are NOT refusals: they surface as themselves (-> INTERNAL);
 *  - behaviour only: an in-memory table store and a socket with real rooms;
 *    no assertion on which methods the handler calls. (The serializer schema
 *    is covered end to end: a wrong one turns every join into INTERNAL.)
 */

const CASINO_LYON = '11111111-1111-4111-8111-111111111111';
const CASINO_PARIS = '22222222-2222-4222-8222-222222222222';
const TABLE = '33333333-3333-4333-8333-333333333333';
const OTHER_TABLE = '44444444-4444-4444-8444-444444444444';
const ROOM = `table:${TABLE}`;

// A table as findById returns it: more fields than the contract.
const dbTable = (over: Record<string, unknown> = {}) => ({
  id: TABLE,
  casinoId: CASINO_LYON,
  name: 'Table 1',
  variant: 'TEXAS_HOLDEM',
  smallBlind: 1,
  bigBlind: 2,
  maxSeats: 2,
  status: 'OPEN',
  moneyOnTable: 300,
  moneyUpdatedAt: null,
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

// In-memory stand-in with findById's contract: the live table of THAT casino in a
// live casino, or NotFoundException; `down` simulates a DB failure. `onRead` lets a
// test look at the world at the moment of the read.
class FakeTables {
  rows = new Map<string, Record<string, unknown>>();
  deletedCasinos = new Set<string>();
  down: Error | null = null;
  onRead: () => void = () => {};
  findById(casinoId: string, id: string): Promise<unknown> {
    this.onRead();
    if (this.down) return Promise.reject(this.down);
    const row = this.rows.get(id);
    if (
      !row ||
      row.casinoId !== casinoId ||
      row.deletedAt ||
      this.deletedCasinos.has(casinoId)
    )
      return Promise.reject(
        new NotFoundException(`Table with ID ${id} not found`),
      );
    return Promise.resolve(structuredClone(row));
  }
}

// ====================================================================== handler
describe('table:join handler (behaviour)', () => {
  let gateway: WebsocketsGateway;
  let db: FakeTables;
  // A fake socket with REAL room membership: tests look at `rooms`, not at calls.
  let socket: {
    id: string;
    data: { user: { id: string } };
    rooms: Set<string>;
    join: (room: string | string[]) => Promise<void>;
    leave: (room: string) => Promise<void>;
    emit: jest.Mock;
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    db = new FakeTables();
    db.rows.set(TABLE, dbTable());
    gateway = new WebsocketsGateway(
      {
        getOrThrow: () => 'https://app.example.test',
      } as unknown as ConfigService,
      { verify: jest.fn() } as unknown as SessionService,
      db as unknown as TablesService,
      { hasStaffAccess: jest.fn() } as unknown as WsStaffAccessService,
    );
    const rooms = new Set<string>(['sock-1']);
    socket = {
      id: 'sock-1',
      data: { user: { id: 'u1' } },
      rooms,
      join: (room) => {
        for (const r of Array.isArray(room) ? room : [room]) rooms.add(r);
        return Promise.resolve();
      },
      leave: (room) => {
        rooms.delete(room);
        return Promise.resolve();
      },
      emit: jest.fn(),
    };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const handlerName = () => {
    const proto = WebsocketsGateway.prototype as unknown as Record<
      string,
      unknown
    >;
    const names = Object.getOwnPropertyNames(proto).filter(
      (n) =>
        typeof proto[n] === 'function' &&
        Reflect.getMetadata(MESSAGE_METADATA, proto[n] as object) ===
          WS_EVENTS.TABLE_JOIN,
    );
    expect(names).toHaveLength(1);
    return names[0];
  };
  const join = (p: unknown) =>
    (
      gateway as unknown as Record<
        string,
        (data: unknown, client: AppSocket) => Promise<unknown>
      >
    )[handlerName()](p, socket as unknown as AppSocket);

  const payload = { casinoId: CASINO_LYON, tableId: TABLE };
  const tableRooms = () => [...socket.rooms].filter((r) => r !== socket.id);

  const failure = async (p: unknown = payload) =>
    join(p).then(
      () => {
        throw new Error('expected a failure, got success');
      },
      (e: unknown) => e,
    );

  it('exactly one handler is subscribed to "table:join"', () => {
    handlerName();
  });

  // ------------------------------------------------------------------ success
  describe('success', () => {
    it('returns exactly { ok: true, snapshot } with the parsed table', async () => {
      await expect(join(payload)).resolves.toStrictEqual({
        ok: true,
        snapshot: tableSchema.parse(dbTable()),
      });
    });

    it('the ack is valid for tableJoinAckSchema, nothing extra', async () => {
      const ack = (await join(payload)) as Record<string, unknown>;
      expect(() => tableJoinAckSchema.parse(ack)).not.toThrow();
      expect(Object.keys(ack).sort()).toEqual(['ok', 'snapshot']);
    });

    it('the snapshot has the contract keys only: no DB-only fields', async () => {
      const ack = (await join(payload)) as {
        snapshot: Record<string, unknown>;
      };
      expect(Object.keys(ack.snapshot).sort()).toEqual(
        Object.keys(tableSchema.shape).sort(),
      );
      for (const seat of ack.snapshot.seats as Record<string, unknown>[]) {
        expect(seat).not.toHaveProperty('tableId');
        expect(seat).not.toHaveProperty('deletedAt');
      }
    });

    it('money and blinds are in the snapshot (public, same as table:state)', async () => {
      db.rows.set(TABLE, dbTable({ moneyOnTable: 999, bigBlind: 50 }));
      await expect(join(payload)).resolves.toMatchObject({
        snapshot: { moneyOnTable: 999, bigBlind: 50 },
      });
    });

    it('the snapshot is THE table asked for', async () => {
      const ack = (await join(payload)) as { snapshot: { id: string } };
      expect(ack.snapshot.id).toBe(TABLE);
    });

    it('ends up in exactly table:<tableId>, nothing else', async () => {
      await join(payload);
      expect(tableRooms()).toEqual([ROOM]);
    });

    it('the room is named after the TABLE, never the casino', async () => {
      await join(payload);
      expect(tableRooms().join()).not.toContain(CASINO_LYON);
    });

    it('is ALREADY in the room when the table is read (F2: no change lost in between)', async () => {
      let inRoomAtRead: boolean | undefined;
      db.onRead = () => {
        inRoomAtRead = socket.rooms.has(ROOM);
      };
      await join(payload);
      expect(inRoomAtRead).toBe(true);
    });

    it('joining twice: ok twice, in the room once', async () => {
      await join(payload);
      await expect(join(payload)).resolves.toMatchObject({ ok: true });
      expect(tableRooms()).toEqual([ROOM]);
    });

    it('never emits anything itself (the reply is the ack)', async () => {
      await join(payload);
      expect(socket.emit).not.toHaveBeenCalled();
    });
  });

  // ------------------------------------------------------------------ refusals
  describe('refusals (findById says not found)', () => {
    const refusals: [string, () => void, unknown][] = [
      ['missing table', () => db.rows.delete(TABLE), payload],
      [
        'deleted table',
        () => db.rows.set(TABLE, dbTable({ deletedAt: new Date() })),
        payload,
      ],
      [
        'table of another casino (the client names the wrong one)',
        () => undefined,
        { casinoId: CASINO_PARIS, tableId: TABLE },
      ],
      [
        'casino deleted, table not',
        () => db.deletedCasinos.add(CASINO_LYON),
        payload,
      ],
    ];

    it.each(refusals)(
      '%s -> WebSocketsException NOT_FOUND',
      async (_l, setup, p) => {
        setup();
        const err = await failure(p);
        expect(err).toBeInstanceOf(WebSocketsException);
        expect((err as WebSocketsException).code).toBe('NOT_FOUND');
      },
    );

    it.each(refusals)('%s -> not in the room', async (_l, setup, p) => {
      setup();
      await failure(p);
      expect(tableRooms()).toEqual([]);
    });

    it.each(refusals)(
      '%s -> the log reason names the table and the casino asked',
      async (_l, setup, p) => {
        setup();
        const err = (await failure(p)) as WebSocketsException;
        const asked = p as { casinoId: string; tableId: string };
        expect(err.reason).toContain(asked.tableId);
        expect(err.reason).toContain(asked.casinoId);
      },
    );

    it('what the client could see is identical for every refusal (D6)', async () => {
      const seen = new Set<string>();
      for (const [, setup, p] of refusals) {
        db = Object.assign(db, { deletedCasinos: new Set<string>() });
        db.rows.set(TABLE, dbTable());
        setup();
        const err = (await failure(p)) as WebSocketsException;
        seen.add(JSON.stringify(err.getError()));
      }
      expect(seen.size).toBe(1);
    });

    it('the NotFound message (internal, may contain ids) never reaches the client', async () => {
      db.findById = () =>
        Promise.reject(new NotFoundException('SECRET-internal-detail'));
      const err = (await failure()) as WebSocketsException;
      expect(JSON.stringify(err.getError())).not.toContain('SECRET');
    });

    it('a refusal does not cost the socket its OTHER rooms', async () => {
      await socket.join(`table:${OTHER_TABLE}`);
      db.rows.delete(TABLE);
      await failure();
      expect(tableRooms()).toEqual([`table:${OTHER_TABLE}`]);
    });
  });

  // ------------------------------------------------------------------ failures
  describe('failures that are NOT refusals (-> INTERNAL through the filter)', () => {
    it('DB down: the error surfaces unchanged, not as NOT_FOUND', async () => {
      const boom = new Error('connection refused');
      db.down = boom;
      const err = await failure();
      expect(err).toBe(boom);
      expect(err).not.toBeInstanceOf(WebSocketsException);
    });

    it('DB down: not in the room', async () => {
      db.down = new Error('connection refused');
      await failure();
      expect(tableRooms()).toEqual([]);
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
      ['seats missing', { seats: undefined }],
    ])(
      'row breaks the contract (%s): fails, not as NOT_FOUND, not in the room',
      async (_l, over) => {
        db.rows.set(TABLE, dbTable(over));
        const err = await failure();
        expect(err).not.toBeInstanceOf(WebSocketsException);
        expect(tableRooms()).toEqual([]);
      },
    );

    it('already in the room from an earlier join, then a failing join -> OUT (ok:false = not in the room)', async () => {
      await join(payload);
      expect(tableRooms()).toEqual([ROOM]);
      db.down = new Error('connection refused');
      await failure();
      expect(tableRooms()).toEqual([]);
    });

    it('the join itself fails (adapter down): no { ok: true }', async () => {
      socket.join = () => Promise.reject(new Error('adapter down'));
      await expect(join(payload)).rejects.toThrow('adapter down');
    });
  });

  // ------------------------------------------------------------------ wiring
  it('the payload parameter is the DTO CLASS (otherwise nothing is validated)', () => {
    const types = Reflect.getMetadata(
      'design:paramtypes',
      WebsocketsGateway.prototype,
      handlerName(),
    ) as unknown[];
    expect(types[0]).toBe(TableJoinDto);
  });
});

// ====================================================================== DTO
describe('TableJoinDto validation (challenge)', () => {
  // Same options as the global pipe in app.config.ts.
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });
  const meta: ArgumentMetadata = { type: 'body', metatype: TableJoinDto };
  const validate = (value: unknown) => pipe.transform(value, meta);

  it('valid payload passes', async () => {
    await expect(
      validate({ casinoId: CASINO_LYON, tableId: TABLE }),
    ).resolves.toBeInstanceOf(TableJoinDto);
  });

  it.each([
    ['missing tableId', { casinoId: CASINO_LYON }],
    ['missing casinoId', { tableId: TABLE }],
    ['empty object', {}],
    ['tableId not a UUID', { casinoId: CASINO_LYON, tableId: 'abc' }],
    ['casinoId not a UUID', { casinoId: '1', tableId: TABLE }],
    ['tableId is a number', { casinoId: CASINO_LYON, tableId: 42 }],
    ['tableId is an array', { casinoId: CASINO_LYON, tableId: [TABLE] }],
    ['tableId is an object', { casinoId: CASINO_LYON, tableId: { id: TABLE } }],
    ['tableId is null', { casinoId: CASINO_LYON, tableId: null }],
    ['extra field', { casinoId: CASINO_LYON, tableId: TABLE, admin: true }],
    [
      'UUID with surrounding spaces',
      { casinoId: CASINO_LYON, tableId: ` ${TABLE} ` },
    ],
    [
      'SQL-ish tableId',
      { casinoId: CASINO_LYON, tableId: `${TABLE}' OR '1'='1` },
    ],
  ])('%s -> BadRequestException', async (_l, value) => {
    await expect(validate(value)).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([
    ['a string', 'table-123'],
    ['null', null],
    ['undefined', undefined],
    ['an array', [CASINO_LYON, TABLE]],
    ['a number', 7],
  ])('payload that is %s -> BadRequestException', async (_l, value) => {
    await expect(validate(value)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a __proto__ key does not sneak through', async () => {
    const value = JSON.parse(
      `{"casinoId":"${CASINO_LYON}","tableId":"${TABLE}","__proto__":{"admin":true}}`,
    ) as unknown;
    const out = (await validate(value).catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (out) expect(out.admin).toBeUndefined();
  });
});
