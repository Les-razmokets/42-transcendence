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
import { WsTableJoinService } from '../websockets.join-table.service';
import { WebSocketsException } from '../utils/websockets.exception';
import {
  StaffJoinDto,
  StaffLeaveDto,
  TableJoinDto,
  TableLeaveDto,
} from '../dto/websockets.dto';
import { SessionService } from '../../auth/session.service';
import { CasinosAccessService } from '../../casinos/casinos-access.service';
import { CasinoRole, Role } from '../../generated/prisma/client';
import type { AppSocket } from '../utils/websockets.types';

/*
 * Challenge tests for issue 3 steps 5-7, written from the RULES:
 *  table:leave / staff:leave
 *   - leave exactly the room built by rooms.ts, nothing else; no DB check;
 *   - fire-and-forget: return nothing (no ack), emit nothing;
 *   - payload still validated (UUID): garbage is INVALID (warn), not a TypeError.
 *  staff:join
 *   - access = CasinosAccessService.assertAccess(user, casinoId, FLOOR): any staff
 *     level, global admins included (D4);
 *   - ONLY NotFound/Forbidden become NOT_FOUND (identical for the client, D6), with
 *     the casino id in the log reason; anything else propagates unchanged;
 *   - join `casino:<id>:staff` only after the check, then return exactly { ok: true }.
 *  Both joins declare a response schema (global serializer); leaves return nothing.
 */

const CASINO = '11111111-1111-4111-8111-111111111111';
const TABLE = '33333333-3333-4333-8333-333333333333';
const USER = { id: 'u1', role: Role.USER, exp: 9_999_999_999 };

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
  let assertCanJoin: jest.Mock<WsTableJoinService['assertCanJoin']>;
  let socket: FakeSocket;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    assertAccess = jest.fn<CasinosAccessService['assertAccess']>();
    assertAccess.mockResolvedValue(undefined);
    assertCanJoin = jest.fn<WsTableJoinService['assertCanJoin']>();
    gateway = new WebsocketsGateway(
      {
        getOrThrow: () => 'https://app.example.test',
      } as unknown as ConfigService,
      { verify: jest.fn() } as unknown as SessionService,
      { assertCanJoin } as unknown as WsTableJoinService,
      { assertAccess } as unknown as CasinosAccessService,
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
      expect(assertCanJoin).not.toHaveBeenCalled();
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
  describe('staff:join', () => {
    const join = () => call(WS_EVENTS.STAFF_JOIN, { casinoId: CASINO });

    it('allowed -> joins exactly casino:<id>:staff and returns exactly { ok: true }', async () => {
      await expect(join()).resolves.toStrictEqual({ ok: true });
      expect(socket.join).toHaveBeenCalledTimes(1);
      expect(socket.join).toHaveBeenCalledWith(`casino:${CASINO}:staff`);
    });

    it('asks assertAccess for the SOCKET user, that casino, at FLOOR level', async () => {
      await join();
      expect(assertAccess).toHaveBeenCalledTimes(1);
      const [user, casinoId, minRole] = assertAccess.mock.calls[0];
      expect(user).toBe(socket.data.user);
      expect(casinoId).toBe(CASINO);
      // FLOOR, not OWNER: every staff level may watch the staff room
      expect(minRole).toBe(CasinoRole.FLOOR);
    });

    it('never uses a user id from the payload', async () => {
      await call(WS_EVENTS.STAFF_JOIN, {
        casinoId: CASINO,
        userId: 'someone-else',
      });
      expect((assertAccess.mock.calls[0][0] as { id: string }).id).toBe(
        USER.id,
      );
    });

    it('checks BEFORE joining', async () => {
      const order: string[] = [];
      assertAccess.mockImplementation(() => {
        order.push('check');
        return Promise.resolve();
      });
      socket.join.mockImplementation(() => {
        order.push('join');
      });
      await join();
      expect(order).toEqual(['check', 'join']);
    });

    describe('refusals (D6)', () => {
      const refused = async (thrown: unknown) => {
        assertAccess.mockRejectedValue(thrown);
        const err = await join().then(
          () => {
            throw new Error('expected a refusal, got success');
          },
          (e: unknown) => e,
        );
        expect(socket.join).not.toHaveBeenCalled();
        return err;
      };

      it.each([
        [
          'NotFoundException (casino missing / not a member)',
          new NotFoundException(),
        ],
        ['ForbiddenException (role too low)', new ForbiddenException()],
        [
          'NotFoundException with a message',
          new NotFoundException('casino gone'),
        ],
      ])(
        '%s -> WebSocketsException NOT_FOUND, never joins',
        async (_l, thrown) => {
          const err = await refused(thrown);
          expect(err).toBeInstanceOf(WebSocketsException);
          expect((err as WebSocketsException).code).toBe('NOT_FOUND');
        },
      );

      it('NotFound and Forbidden look identical to the client', async () => {
        const a = (await refused(
          new NotFoundException(),
        )) as WebSocketsException;
        socket.join.mockClear();
        const b = (await refused(
          new ForbiddenException(),
        )) as WebSocketsException;
        expect(JSON.stringify(a.getError())).toBe(JSON.stringify(b.getError()));
        expect(a.code).toBe(b.code);
      });

      it('the log reason names the casino (the filter never logs the payload)', async () => {
        const err = (await refused(
          new NotFoundException(),
        )) as WebSocketsException;
        expect(err.reason).toContain(CASINO);
      });

      it('the reason never reaches what a client could see', async () => {
        const err = (await refused(
          new NotFoundException(),
        )) as WebSocketsException;
        expect(JSON.stringify(err.getError())).not.toContain(CASINO);
      });

      it.each([
        ['a plain Error (DB down)', new Error('connection refused')],
        ['an UnauthorizedException', new UnauthorizedException()],
        ['a BadRequestException', new BadRequestException('x')],
        [
          'a WebSocketsException already',
          new WebSocketsException('RATE_LIMITED'),
        ],
        ['a thrown string', 'boom'],
      ])(
        '%s propagates UNCHANGED (not disguised as NOT_FOUND)',
        async (_l, thrown) => {
          const err = await refused(thrown);
          expect(err).toBe(thrown);
        },
      );
    });

    it('a join failure is NOT translated, even if it looks like a 404', async () => {
      // Proves the try/catch only wraps the access check.
      const weird = new NotFoundException('adapter lost the room');
      socket.join.mockImplementation(() => Promise.reject(weird));
      const err = await join().catch((e: unknown) => e);
      expect(err).toBe(weird);
      expect(err).not.toBeInstanceOf(WebSocketsException);
    });

    it('emits nothing itself (the reply is the ack)', async () => {
      await join();
      expect(socket.emit).not.toHaveBeenCalled();
    });

    it('staff:join never touches table rooms', async () => {
      await join();
      expect(String(socket.join.mock.calls[0][0])).not.toContain('table:');
      expect(assertCanJoin).not.toHaveBeenCalled();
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
