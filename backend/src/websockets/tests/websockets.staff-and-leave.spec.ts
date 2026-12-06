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
  ForbiddenException,
  Logger,
  NotFoundException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MESSAGE_METADATA } from '@nestjs/websockets/constants';
import { WS_EVENTS } from '@transcendence/shared';
import { WebsocketsGateway } from '../websockets.gateway';
import { TablesService } from '../../tables/tables.service';
import { WebSocketsException } from '../utils/websockets.exception';
import {
  StaffJoinDto,
  StaffLeaveDto,
  TableJoinDto,
  TableLeaveDto,
} from '../dto/websockets.dto';
import { SessionService } from '../../auth/session.service';
import { CasinosAccessService } from '../../casinos/casinos-access.service';
import { UsersService } from '../../users/users.service';
import { WsStaffAccessService } from '../websockets.staff-access.service';
import { CasinoRole, Role } from '../../generated/prisma/client';
import type { AppSocket } from '../utils/websockets.types';

/*
 * Challenge tests for issue 3 steps 5-7, written from the RULES:
 *  table:leave / staff:leave
 *   - leave exactly the room built by rooms.ts, nothing else; no DB check;
 *   - fire-and-forget: return nothing (no ack), emit nothing;
 *   - payload still validated (UUID): garbage is INVALID (warn), not a TypeError.
 *  staff:join (issue 3, reworked after the issue 7 PR review)
 *   - JOIN FIRST, then check: a member removed between the two must not be missed;
 *   - access = the shared rule (WsStaffAccessService): user re-read FROM THE DB
 *     (role, deletedAt), then assertAccess(user, casinoId, FLOOR): any staff
 *     level, global admins included (D4);
 *   - refusals (NotFound/Forbidden, deleted or missing user) become the same
 *     NOT_FOUND (D6), with the casino id in the log reason; anything else
 *     propagates unchanged;
 *   - ANY failure after the join leaves the room: ok:false = not in the room;
 *   - success: exactly { ok: true }.
 *  Both joins declare a response schema (global serializer); leaves return nothing.
 */

const CASINO = '11111111-1111-4111-8111-111111111111';
const TABLE = '33333333-3333-4333-8333-333333333333';
const USER = {
  id: 'u1',
  role: Role.USER,
  exp: 9_999_999_999,
  sessionId: 'sess-1',
};
// The same user as the DB returns it (the source of truth for staff:join).
const dbUser = (over: Record<string, unknown> = {}) =>
  ({
    id: USER.id,
    role: Role.USER,
    deletedAt: null,
    ...over,
  }) as unknown as Awaited<ReturnType<UsersService['findById']>>;

type FakeSocket = {
  id: string;
  data: { user: typeof USER };
  join: jest.Mock<(room: string) => Promise<void> | void>;
  leave: jest.Mock<(room: string) => Promise<void> | void>;
  emit: jest.Mock;
};

const handlerNameFor = (event: string) => {
  const proto = WebsocketsGateway.prototype as unknown as Record<
    string,
    unknown
  >;
  const names = Object.getOwnPropertyNames(proto).filter(
    (n) =>
      typeof proto[n] === 'function' &&
      Reflect.getMetadata(MESSAGE_METADATA, proto[n] as object) === event,
  );
  expect(names).toHaveLength(1);
  return names[0];
};

describe('issue 3 handlers: leaves and staff room (challenge)', () => {
  let gateway: WebsocketsGateway;
  let assertAccess: jest.Mock<CasinosAccessService['assertAccess']>;
  let findById: jest.Mock<TablesService['findById']>;
  let users: { findById: jest.Mock<UsersService['findById']> };
  let socket: FakeSocket;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    assertAccess = jest.fn<CasinosAccessService['assertAccess']>();
    assertAccess.mockResolvedValue(undefined);
    findById = jest.fn<TablesService['findById']>();
    users = { findById: jest.fn<UsersService['findById']>() };
    users.findById.mockResolvedValue(dbUser());
    gateway = new WebsocketsGateway(
      {
        getOrThrow: () => 'https://app.example.test',
      } as unknown as ConfigService,
      { verify: jest.fn() } as unknown as SessionService,
      { findById } as unknown as TablesService,
      // the REAL shared rule, on top of a fake DB
      new WsStaffAccessService(
        users as unknown as UsersService,
        { assertAccess } as unknown as CasinosAccessService,
      ),
    );
    socket = {
      id: 'sock-1',
      data: { user: USER },
      join: jest.fn<(room: string) => Promise<void> | void>(),
      leave: jest.fn<(room: string) => Promise<void> | void>(),
      emit: jest.fn(),
    };
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const call = (event: string, payload: unknown) =>
    (
      gateway as unknown as Record<
        string,
        (data: unknown, client: AppSocket) => Promise<unknown>
      >
    )[handlerNameFor(event)](payload, socket as unknown as AppSocket);

  // ================================================================ wiring
  describe('wiring', () => {
    it.each([
      WS_EVENTS.TABLE_JOIN,
      WS_EVENTS.TABLE_LEAVE,
      WS_EVENTS.STAFF_JOIN,
      WS_EVENTS.STAFF_LEAVE,
    ])('exactly one handler is subscribed to %s', (event) => {
      handlerNameFor(event);
    });

    it.each([
      [WS_EVENTS.TABLE_JOIN, TableJoinDto],
      [WS_EVENTS.TABLE_LEAVE, TableLeaveDto],
      [WS_EVENTS.STAFF_JOIN, StaffJoinDto],
      [WS_EVENTS.STAFF_LEAVE, StaffLeaveDto],
    ])(
      '%s payload is typed as its DTO class (or nothing is validated)',
      (event, dto) => {
        const types = Reflect.getMetadata(
          'design:paramtypes',
          WebsocketsGateway.prototype,
          handlerNameFor(event),
        ) as unknown[];
        expect(types[0]).toBe(dto);
      },
    );

    it.each([WS_EVENTS.TABLE_JOIN, WS_EVENTS.STAFF_JOIN])(
      '%s declares a response schema (the global serializer rejects acks without one)',
      (event) => {
        const proto = WebsocketsGateway.prototype as unknown as Record<
          string,
          object
        >;
        const options = Reflect.getMetadata(
          'class_serializer:options',
          proto[handlerNameFor(event)],
        ) as { schema?: unknown } | undefined;
        expect(options?.schema).toBeDefined();
      },
    );
  });

  // ================================================================ table:leave
  describe('table:leave', () => {
    it('leaves exactly table:<tableId> and nothing else', async () => {
      await call(WS_EVENTS.TABLE_LEAVE, { tableId: TABLE });
      expect(socket.leave).toHaveBeenCalledTimes(1);
      expect(socket.leave).toHaveBeenCalledWith(`table:${TABLE}`);
    });

    it('returns nothing (no ack) and emits nothing', async () => {
      await expect(
        call(WS_EVENTS.TABLE_LEAVE, { tableId: TABLE }),
      ).resolves.toBeUndefined();
      expect(socket.emit).not.toHaveBeenCalled();
    });

    it('never touches the DB or the access checks', async () => {
      await call(WS_EVENTS.TABLE_LEAVE, { tableId: TABLE });
      expect(findById).not.toHaveBeenCalled();
      expect(assertAccess).not.toHaveBeenCalled();
    });

    it('never joins anything', async () => {
      await call(WS_EVENTS.TABLE_LEAVE, { tableId: TABLE });
      expect(socket.join).not.toHaveBeenCalled();
    });

    it.each([
      ['its own user room name', `user:${USER.id}`],
      ['a staff room name', `casino:${CASINO}:staff`],
      ['an empty string', ''],
    ])(
      'a crafted id (%s) can only ever target a table: room',
      async (_l, crafted) => {
        await call(WS_EVENTS.TABLE_LEAVE, { tableId: crafted });
        const room = String(socket.leave.mock.calls[0][0]);
        expect(room.startsWith('table:')).toBe(true);
        expect(room).not.toBe(`user:${USER.id}`);
      },
    );

    it('a leave failure is awaited and propagates', async () => {
      socket.leave.mockImplementation(() =>
        Promise.reject(new Error('adapter down')),
      );
      await expect(
        call(WS_EVENTS.TABLE_LEAVE, { tableId: TABLE }),
      ).rejects.toThrow('adapter down');
    });
  });

  // ================================================================ staff:leave
  describe('staff:leave', () => {
    it('leaves exactly casino:<casinoId>:staff and nothing else', async () => {
      await call(WS_EVENTS.STAFF_LEAVE, { casinoId: CASINO });
      expect(socket.leave).toHaveBeenCalledTimes(1);
      expect(socket.leave).toHaveBeenCalledWith(`casino:${CASINO}:staff`);
    });

    it('returns nothing (no ack), emits nothing, checks nothing', async () => {
      await expect(
        call(WS_EVENTS.STAFF_LEAVE, { casinoId: CASINO }),
      ).resolves.toBeUndefined();
      expect(socket.emit).not.toHaveBeenCalled();
      expect(assertAccess).not.toHaveBeenCalled();
      expect(socket.join).not.toHaveBeenCalled();
    });

    it('a crafted id can only ever target a staff room', async () => {
      await call(WS_EVENTS.STAFF_LEAVE, { casinoId: `x:staff` });
      const room = String(socket.leave.mock.calls[0][0]);
      expect(room.startsWith('casino:')).toBe(true);
      expect(room.endsWith(':staff')).toBe(true);
    });
  });

  // ================================================================ staff:join
  // PR review rules: JOIN FIRST, then check with the shared rule (user re-read
  // from the DB); any failure after the join leaves the room (ok:false = not in it).
  describe('staff:join', () => {
    let rooms: Set<string>;
    let order: string[];
    const STAFF = `casino:${CASINO}:staff`;
    const join = () => call(WS_EVENTS.STAFF_JOIN, { casinoId: CASINO });

    beforeEach(() => {
      rooms = new Set(['sock-1']);
      order = [];
      socket.join.mockImplementation((room) => {
        order.push('join');
        rooms.add(room);
      });
      socket.leave.mockImplementation((room) => {
        order.push('leave');
        rooms.delete(room);
      });
      assertAccess.mockImplementation(() => {
        order.push('check');
        return Promise.resolve();
      });
    });

    const failure = () =>
      join().then(
        () => {
          throw new Error('expected a failure, got success');
        },
        (e: unknown) => e,
      );

    it('allowed -> ends up in exactly casino:<id>:staff and returns exactly { ok: true }', async () => {
      await expect(join()).resolves.toStrictEqual({ ok: true });
      expect([...rooms].filter((r) => r !== 'sock-1')).toEqual([STAFF]);
    });

    it('JOINS FIRST, then checks (no removal can slip between the two)', async () => {
      await join();
      expect(order).toEqual(['join', 'check']);
    });

    it('checks the user AS IN THE DB, not the socket copy (role read from the DB)', async () => {
      users.findById.mockResolvedValue(dbUser({ role: Role.ADMIN }));
      await join();
      const [user, casinoId, minRole] = assertAccess.mock.calls[0];
      expect((user as { role: string }).role).toBe(Role.ADMIN); // socket says USER
      expect(casinoId).toBe(CASINO);
      // FLOOR, not OWNER: every staff level may watch the staff room
      expect(minRole).toBe(CasinoRole.FLOOR);
    });

    it('re-reads the SOCKET user, never a user id from the payload', async () => {
      await call(WS_EVENTS.STAFF_JOIN, {
        casinoId: CASINO,
        userId: 'someone-else',
      });
      expect(users.findById).toHaveBeenCalledWith(USER.id);
    });

    describe('refusals (D6)', () => {
      it.each<[string, () => void]>([
        [
          'NotFoundException (casino missing / not a member)',
          () => assertAccess.mockRejectedValue(new NotFoundException()),
        ],
        [
          'ForbiddenException (role too low)',
          () => assertAccess.mockRejectedValue(new ForbiddenException()),
        ],
        [
          'user deleted since the handshake',
          () =>
            users.findById.mockResolvedValue(dbUser({ deletedAt: new Date() })),
        ],
        [
          'user gone from the DB',
          () => users.findById.mockRejectedValue(new NotFoundException()),
        ],
      ])('%s -> NOT_FOUND, and OUT of the room', async (_l, setup) => {
        setup();
        const err = await failure();
        expect(err).toBeInstanceOf(WebSocketsException);
        expect((err as WebSocketsException).code).toBe('NOT_FOUND');
        expect(rooms.has(STAFF)).toBe(false);
      });

      it('every refusal looks identical to the client', async () => {
        const seen = new Set<string>();
        for (const thrown of [
          new NotFoundException(),
          new ForbiddenException(),
        ]) {
          assertAccess.mockRejectedValue(thrown);
          seen.add(
            JSON.stringify(
              ((await failure()) as WebSocketsException).getError(),
            ),
          );
        }
        users.findById.mockResolvedValue(dbUser({ deletedAt: new Date() }));
        seen.add(
          JSON.stringify(((await failure()) as WebSocketsException).getError()),
        );
        expect(seen.size).toBe(1);
      });

      it('the log reason names the casino (the filter never logs the payload)', async () => {
        assertAccess.mockRejectedValue(new NotFoundException());
        const err = (await failure()) as WebSocketsException;
        expect(err.reason).toContain(CASINO);
      });

      it('the reason never reaches what a client could see', async () => {
        assertAccess.mockRejectedValue(new NotFoundException());
        const err = (await failure()) as WebSocketsException;
        expect(JSON.stringify(err.getError())).not.toContain(CASINO);
      });

      it('already in the room from an earlier join, then refused -> OUT', async () => {
        await join();
        expect(rooms.has(STAFF)).toBe(true);
        assertAccess.mockRejectedValue(new NotFoundException());
        await failure();
        expect(rooms.has(STAFF)).toBe(false);
      });
    });

    describe('failures that are NOT refusals (-> INTERNAL through the filter)', () => {
      it.each([
        ['a plain Error (DB down)', new Error('connection refused')],
        ['an UnauthorizedException', new UnauthorizedException()],
        ['a BadRequestException', new BadRequestException('x')],
        ['a thrown string', 'boom'],
      ])(
        '%s from the check propagates UNCHANGED, and the socket is OUT',
        async (_l, thrown) => {
          assertAccess.mockRejectedValue(thrown);
          const err = await failure();
          expect(err).toBe(thrown);
          expect(rooms.has(STAFF)).toBe(false);
        },
      );

      it('DB down while re-reading the user: unchanged, and OUT', async () => {
        const boom = new Error('db down');
        users.findById.mockRejectedValue(boom);
        await expect(failure()).resolves.toBe(boom);
        expect(rooms.has(STAFF)).toBe(false);
      });

      it('the join itself fails: unchanged, not translated, nothing checked', async () => {
        const weird = new NotFoundException('adapter lost the room');
        socket.join.mockImplementation(() => Promise.reject(weird));
        const err = await failure();
        expect(err).toBe(weird);
        expect(err).not.toBeInstanceOf(WebSocketsException);
      });
    });

    it('a refusal does not cost the socket its other rooms', async () => {
      rooms.add(`table:${TABLE}`);
      rooms.add('casino:other:staff');
      assertAccess.mockRejectedValue(new NotFoundException());
      await failure();
      expect(rooms.has(`table:${TABLE}`)).toBe(true);
      expect(rooms.has('casino:other:staff')).toBe(true);
    });

    it('emits nothing itself (the reply is the ack)', async () => {
      await join();
      expect(socket.emit).not.toHaveBeenCalled();
    });

    it('staff:join never touches table rooms', async () => {
      await join();
      expect([...rooms].some((r) => r.startsWith('table:'))).toBe(false);
      expect(findById).not.toHaveBeenCalled();
    });
  });
});

// ================================================================== DTOs
describe('leave and staff DTO validation (challenge)', () => {
  // Same options as the global pipe in app.config.ts.
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });
  const validate = (metatype: ArgumentMetadata['metatype'], value: unknown) =>
    pipe.transform(value, { type: 'body', metatype });

  it.each([
    [TableLeaveDto, { tableId: TABLE }],
    [StaffJoinDto, { casinoId: CASINO }],
    [StaffLeaveDto, { casinoId: CASINO }],
  ])('%p accepts a valid payload', async (dto, value) => {
    await expect(validate(dto, value)).resolves.toBeInstanceOf(dto);
  });

  const garbage: [string, unknown][] = [
    ['null', null],
    ['undefined', undefined],
    ['a string', 'abc'],
    ['an array', [CASINO]],
    ['empty object', {}],
  ];

  it.each(garbage)('TableLeaveDto rejects %s', async (_l, value) => {
    await expect(validate(TableLeaveDto, value)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it.each([
    ['not a UUID', { tableId: 'abc' }],
    ['a room name', { tableId: `user:${USER.id}` }],
    ['extra field', { tableId: TABLE, casinoId: CASINO }],
    ['a number', { tableId: 1 }],
  ])('TableLeaveDto rejects %s', async (_l, value) => {
    await expect(validate(TableLeaveDto, value)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it.each([StaffJoinDto, StaffLeaveDto])('%p rejects garbage', async (dto) => {
    for (const [, value] of garbage)
      await expect(validate(dto, value)).rejects.toBeInstanceOf(
        BadRequestException,
      );
  });

  it.each([StaffJoinDto, StaffLeaveDto])(
    '%p rejects bad ids and extra fields',
    async (dto) => {
      for (const value of [
        { casinoId: 'abc' },
        { casinoId: `${CASINO}:staff` },
        { casinoId: CASINO, userId: 'someone-else' },
        { casinoId: CASINO, role: 'OWNER' },
        { casinoId: [CASINO] },
      ])
        await expect(validate(dto, value)).rejects.toBeInstanceOf(
          BadRequestException,
        );
    },
  );
});
