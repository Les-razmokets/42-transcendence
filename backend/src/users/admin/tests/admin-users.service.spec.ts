import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { DOMAIN_EVENTS } from '../../../common/domain-events';
import { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AdminUserUpdateDto } from '../../dto/admin-users.dto';
import { UsersService } from '../../users.service';
import { AdminUsersService } from '../admin-users.service';

/*
 * Unit spec for the admin users service, with a stubbed Prisma (no database).
 * The e2e spec proves the real queries; here we check the logic around them
 * and the SHAPE of each query we send.
 */

type Stub = jest.Mock<(...args: unknown[]) => Promise<unknown>>;
// Crée un mock asynchrone qui renvoie toujours `value`.
const stub = (value: unknown): Stub =>
  jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue(value);

// Fabrique une erreur Prisma avec le code donné.
const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('stubbed prisma error', {
    code,
    clientVersion: 'test',
  });

const ADMIN_ID = 'admin-id';
const USER_ID = 'user-id';

describe('AdminUsersService', () => {
  let service: AdminUsersService;
  let findMany: Stub;
  let count: Stub;
  let findFirst: Stub;
  let update: Stub;
  let deleteAccount: Stub;
  let emit: jest.Mock;

  const row = { id: USER_ID, pseudo: 'jdoe', email: 'jdoe@test.local' };

  beforeEach(async () => {
    findMany = stub([row]);
    count = stub(1);
    findFirst = stub(row);
    update = stub(row);
    deleteAccount = stub(undefined);
    emit = jest.fn();
    const prismaUser = { findMany, count, findFirst, update };
    // $transaction in both forms: an array (list: the queries are already
    // started, wait for all) or a callback (update: read then write, given the
    // same stubbed client as `tx`).
    const $transaction = jest.fn((arg: unknown) =>
      typeof arg === 'function'
        ? (arg as (tx: unknown) => Promise<unknown>)({ user: prismaUser })
        : Promise.all(arg as Promise<unknown>[]),
    );

    const moduleRef = await Test.createTestingModule({
      providers: [
        AdminUsersService,
        {
          provide: PrismaService,
          useValue: {
            user: prismaUser,
            $transaction,
          },
        },
        { provide: UsersService, useValue: { deleteAccount } },
        { provide: EventEmitter2, useValue: { emit } },
      ],
    }).compile();

    service = moduleRef.get(AdminUsersService);
  });

  // Fabrique un DTO de modification avec les champs donnés.
  const dto = (fields: Record<string, unknown>) =>
    Object.assign(new AdminUserUpdateDto(), fields);

  describe('list', () => {
    it('returns the page with the total and hides deleted users', async () => {
      const page = await service.list(1, 20);

      expect(page).toEqual({ items: [row], total: 1, page: 1, limit: 20 });
      const query = findMany.mock.calls[0][0] as Prisma.UserFindManyArgs;
      expect(query.where).toEqual({ deletedAt: null });
      expect(count).toHaveBeenCalledWith({ where: { deletedAt: null } });
    });

    it('skips the previous pages', async () => {
      await service.list(3, 10);

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 20, take: 10 }),
      );
    });

    it('orders with a tie-breaker so pages stay stable', async () => {
      await service.list(1, 20);

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        }),
      );
    });

    it('never reads the password hash', async () => {
      await service.list(1, 20);

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ omit: { passwordHash: true } }),
      );
    });

    it('searches pseudo and email, case insensitive, in the list AND the count', async () => {
      await service.list(1, 20, 'DoE');

      const where = {
        deletedAt: null,
        OR: [
          { pseudo: { contains: 'DoE', mode: 'insensitive' } },
          { email: { contains: 'DoE', mode: 'insensitive' } },
        ],
      };
      expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
      expect(count).toHaveBeenCalledWith({ where });
    });

    it('an empty search is no filter', async () => {
      await service.list(1, 20, '');

      expect(count).toHaveBeenCalledWith({ where: { deletedAt: null } });
    });
  });

  describe('findOne', () => {
    it('returns an active user, without the password hash', async () => {
      await expect(service.findOne(USER_ID)).resolves.toBe(row);

      expect(findFirst).toHaveBeenCalledWith({
        where: { id: USER_ID, deletedAt: null },
        omit: { passwordHash: true },
      });
    });

    it('404 when the user is unknown or deleted', async () => {
      findFirst.mockResolvedValue(null);

      await expect(service.findOne(USER_ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('update', () => {
    it('writes only the 4 editable fields, on an active user', async () => {
      await expect(
        service.update(ADMIN_ID, USER_ID, dto({ firstName: 'Jane' })),
      ).resolves.toBe(row);

      expect(update).toHaveBeenCalledWith({
        where: { id: USER_ID, deletedAt: null },
        data: {
          firstName: 'Jane',
          lastName: undefined,
          phone: undefined,
          role: undefined,
        },
        omit: { passwordHash: true },
      });
    });

    it('phone: null removes the number', async () => {
      await service.update(ADMIN_ID, USER_ID, dto({ phone: null }));

      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ phone: null }),
        }),
      );
    });

    it('can change the role of another user', async () => {
      await service.update(ADMIN_ID, USER_ID, dto({ role: 'ADMIN' }));

      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ role: 'ADMIN' }),
        }),
      );
    });

    it.each([
      ['an empty body', {}],
      ['only undefined fields', { firstName: undefined }],
      ['firstName: null', { firstName: null }],
      ['lastName: null', { lastName: null }],
      ['role: null', { role: null }],
    ])('400 for %s, nothing written', async (_label, fields) => {
      await expect(
        service.update(ADMIN_ID, USER_ID, dto(fields)),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(update).not.toHaveBeenCalled();
    });

    it('409 when an admin changes their own role, nothing written', async () => {
      await expect(
        service.update(ADMIN_ID, ADMIN_ID, dto({ role: 'USER' })),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(update).not.toHaveBeenCalled();
    });

    it('an admin can still edit their own name', async () => {
      await service.update(ADMIN_ID, ADMIN_ID, dto({ firstName: 'Me' }));

      expect(update).toHaveBeenCalled();
    });

    it('404 when Prisma finds no active user (P2025)', async () => {
      update.mockRejectedValue(prismaError('P2025'));

      await expect(
        service.update(ADMIN_ID, USER_ID, dto({ firstName: 'Jane' })),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('other Prisma errors are not hidden', async () => {
      const error = prismaError('P2002');
      update.mockRejectedValue(error);

      await expect(
        service.update(ADMIN_ID, USER_ID, dto({ firstName: 'Jane' })),
      ).rejects.toBe(error);
    });
  });

  describe('update, user.role-changed', () => {
    // update also emits user.updated-by-admin (the email): only look at the role event here.
    const roleEvents = () =>
      emit.mock.calls.filter(
        ([name]) => name === DOMAIN_EVENTS.USER_ROLE_CHANGED,
      );

    it('is emitted once, with the user id only, AFTER the write', async () => {
      emit.mockImplementation(() => {
        expect(update).toHaveBeenCalledTimes(1);
      });
      await service.update(ADMIN_ID, USER_ID, dto({ role: 'USER' }));

      expect(roleEvents()).toEqual([
        [DOMAIN_EVENTS.USER_ROLE_CHANGED, { userId: USER_ID }],
      ]);
    });

    it('is not emitted when the role is not part of the update', async () => {
      await service.update(ADMIN_ID, USER_ID, dto({ firstName: 'Jane' }));

      expect(roleEvents()).toEqual([]);
    });

    it('is not emitted when the change is refused or fails', async () => {
      await expect(
        service.update(ADMIN_ID, ADMIN_ID, dto({ role: 'USER' })),
      ).rejects.toBeInstanceOf(ConflictException);
      update.mockRejectedValue(prismaError('P2025'));
      await expect(
        service.update(ADMIN_ID, USER_ID, dto({ role: 'USER' })),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(emit).not.toHaveBeenCalled();
    });
  });

  /*
   * Ticket #16: a successful admin edit emails the user. The event carries the
   * user's id and address (from the updated row), the NAMES of the fields sent
   * (role included, never their values), the time, and no language: the email
   * is always in English. A refused or failed edit emits nothing.
   */
  describe('update, user.updated-by-admin', () => {
    const adminEvents = () =>
      emit.mock.calls.filter(
        ([name]) => name === DOMAIN_EVENTS.USER_UPDATED_BY_ADMIN,
      );
    const onlyPayload = () => {
      expect(adminEvents()).toHaveLength(1);
      return adminEvents()[0][1] as Record<string, unknown>;
    };

    it('is emitted once, AFTER the write', async () => {
      emit.mockImplementation((name) => {
        if (name === DOMAIN_EVENTS.USER_UPDATED_BY_ADMIN)
          expect(update).toHaveBeenCalledTimes(1);
      });
      await service.update(ADMIN_ID, USER_ID, dto({ firstName: 'Jane' }));

      expect(adminEvents()).toHaveLength(1);
    });

    it("carries the user's id and the address of the updated row", async () => {
      await service.update(ADMIN_ID, USER_ID, dto({ firstName: 'Jane' }));

      const payload = onlyPayload();
      expect(payload.userId).toBe(USER_ID);
      expect(payload.email).toBe(row.email);
    });

    it('carries the time of the change', async () => {
      const before = Date.now();
      await service.update(ADMIN_ID, USER_ID, dto({ firstName: 'Jane' }));

      const { at } = onlyPayload();
      expect(at).toBeInstanceOf(Date);
      expect((at as Date).getTime()).toBeGreaterThanOrEqual(before);
      expect((at as Date).getTime()).toBeLessThanOrEqual(Date.now());
    });

    it('carries no language: the email is always in English', async () => {
      await service.update(ADMIN_ID, USER_ID, dto({ firstName: 'Jane' }));

      expect(onlyPayload()).not.toHaveProperty('language');
    });

    it.each([
      ['a name only', { firstName: 'Jane' }, ['firstName']],
      ['the role only', { role: 'ADMIN' }, ['role']],
      ['phone: null (number removed)', { phone: null }, ['phone']],
      [
        'every field',
        {
          firstName: 'Jane',
          lastName: 'Doe',
          phone: '+41790000000',
          role: 'USER',
        },
        ['firstName', 'lastName', 'phone', 'role'],
      ],
    ])('names the fields sent: %s', async (_label, body, expected) => {
      await service.update(ADMIN_ID, USER_ID, dto(body));

      expect([...(onlyPayload().fields as string[])].sort()).toEqual(
        [...expected].sort(),
      );
    });

    it('does not name a field that is present but undefined', async () => {
      await service.update(
        ADMIN_ID,
        USER_ID,
        dto({ firstName: 'Jane', lastName: undefined }),
      );

      expect(onlyPayload().fields).toEqual(['firstName']);
    });

    it('never carries the values', async () => {
      await service.update(
        ADMIN_ID,
        USER_ID,
        dto({ firstName: 'Jane', phone: '+41790000000', role: 'ADMIN' }),
      );

      const json = JSON.stringify(onlyPayload());
      expect(json).not.toContain('Jane');
      expect(json).not.toContain('790000000');
      expect(json).not.toContain('ADMIN');
    });

    it('is also emitted when an admin edits their own account', async () => {
      await service.update(ADMIN_ID, ADMIN_ID, dto({ firstName: 'Jane' }));

      expect(adminEvents()).toHaveLength(1);
    });

    it.each([
      ['400, empty body', ADMIN_ID, USER_ID, {}],
      ['400, firstName: null', ADMIN_ID, USER_ID, { firstName: null }],
      ['409, own role', ADMIN_ID, ADMIN_ID, { role: 'USER' }],
    ])(
      'is not emitted when refused (%s)',
      async (_label, adminId, id, body) => {
        await expect(service.update(adminId, id, dto(body))).rejects.toThrow();

        expect(update).not.toHaveBeenCalled();
        expect(adminEvents()).toEqual([]);
      },
    );

    it('is not emitted when the write fails (404)', async () => {
      update.mockRejectedValue(prismaError('P2025'));
      await expect(
        service.update(ADMIN_ID, USER_ID, dto({ firstName: 'Jane' })),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(adminEvents()).toEqual([]);
    });
  });

  /*
   * The admin form always sends firstName, lastName, phone and role. The service
   * compares with the database: only the fields that REALLY change are written,
   * named in the email and trigger the role event. Nothing changed: 200 with the
   * current row, no write, no event.
   */
  describe('update, only what really changed', () => {
    // The user as stored, and the body the admin form sends when nothing is touched.
    const stored = {
      ...row,
      firstName: 'Alice',
      lastName: 'Martin',
      phone: '+41791234567',
      role: 'USER',
    };
    const formBody = {
      firstName: 'Alice',
      lastName: 'Martin',
      phone: '+41791234567',
      role: 'USER',
    };

    const eventsNamed = (name: string) =>
      emit.mock.calls.filter(([n]) => n === name);
    const adminEvents = () => eventsNamed(DOMAIN_EVENTS.USER_UPDATED_BY_ADMIN);
    const roleEvents = () => eventsNamed(DOMAIN_EVENTS.USER_ROLE_CHANGED);
    const namedFields = () =>
      (adminEvents()[0][1] as { fields: string[] }).fields;

    beforeEach(() => {
      findFirst.mockResolvedValue(stored);
    });

    it('reads the active user before writing', async () => {
      await service.update(
        ADMIN_ID,
        USER_ID,
        dto({ ...formBody, firstName: 'Bea' }),
      );

      expect(findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: USER_ID, deletedAt: null } }),
      );
      expect(findFirst.mock.invocationCallOrder[0]).toBeLessThan(
        update.mock.invocationCallOrder[0],
      );
    });

    it('the whole form sent, one field changed: only that field is named', async () => {
      await service.update(
        ADMIN_ID,
        USER_ID,
        dto({ ...formBody, firstName: 'Bea' }),
      );

      expect(adminEvents()).toHaveLength(1);
      expect(namedFields()).toEqual(['firstName']);
    });

    it('two fields changed out of four: both, and only them', async () => {
      await service.update(
        ADMIN_ID,
        USER_ID,
        dto({ ...formBody, lastName: 'Keller', role: 'ADMIN' }),
      );

      expect([...namedFields()].sort()).toEqual(['lastName', 'role']);
    });

    it('nothing changed: the current row, no write, no event', async () => {
      await expect(
        service.update(ADMIN_ID, USER_ID, dto(formBody)),
      ).resolves.toEqual(stored);

      expect(update).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('phone: null on a number already empty is not a change', async () => {
      findFirst.mockResolvedValue({ ...stored, phone: null });

      await service.update(
        ADMIN_ID,
        USER_ID,
        dto({ ...formBody, phone: null }),
      );

      expect(update).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('phone: null on an existing number is a change', async () => {
      await service.update(
        ADMIN_ID,
        USER_ID,
        dto({ ...formBody, phone: null }),
      );

      expect(namedFields()).toEqual(['phone']);
    });

    it('a number set on an empty phone is a change', async () => {
      findFirst.mockResolvedValue({ ...stored, phone: null });

      await service.update(ADMIN_ID, USER_ID, dto(formBody));

      expect(namedFields()).toEqual(['phone']);
    });

    it('same role sent with another change: no user.role-changed', async () => {
      await service.update(
        ADMIN_ID,
        USER_ID,
        dto({ ...formBody, firstName: 'Bea' }),
      );

      expect(roleEvents()).toEqual([]);
      expect(namedFields()).not.toContain('role');
    });

    it('a really different role: user.role-changed once, and role named', async () => {
      await service.update(
        ADMIN_ID,
        USER_ID,
        dto({ ...formBody, role: 'ADMIN' }),
      );

      expect(roleEvents()).toEqual([
        [DOMAIN_EVENTS.USER_ROLE_CHANGED, { userId: USER_ID }],
      ]);
      expect(namedFields()).toEqual(['role']);
    });

    it('a field not sent is never named, even if it would differ', async () => {
      await service.update(ADMIN_ID, USER_ID, dto({ firstName: 'Bea' }));

      expect(namedFields()).toEqual(['firstName']);
    });

    it('an admin editing their own account, nothing changed: no email', async () => {
      const { role: _role, ...ownForm } = formBody; // the form never sends their own role
      await service.update(ADMIN_ID, ADMIN_ID, dto(ownForm));

      expect(update).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('404 when the user does not exist or is deleted: nothing written, no event', async () => {
      findFirst.mockResolvedValue(null);

      await expect(
        service.update(
          ADMIN_ID,
          USER_ID,
          dto({ ...formBody, firstName: 'Bea' }),
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(update).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('404 when the account is deleted between the read and the write: no event', async () => {
      update.mockRejectedValue(prismaError('P2025'));

      await expect(
        service.update(
          ADMIN_ID,
          USER_ID,
          dto({ ...formBody, firstName: 'Bea' }),
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(emit).not.toHaveBeenCalled();
    });

    it('the write keeps the deletedAt guard', async () => {
      await service.update(
        ADMIN_ID,
        USER_ID,
        dto({ ...formBody, firstName: 'Bea' }),
      );

      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: USER_ID, deletedAt: null } }),
      );
    });
  });

  describe('remove', () => {
    it('deletes another user through the GDPR flow, email in English', async () => {
      await service.remove(ADMIN_ID, USER_ID);

      expect(deleteAccount).toHaveBeenCalledWith(USER_ID, 'en');
    });

    it('409 when an admin targets their own account, nothing deleted', async () => {
      await expect(service.remove(ADMIN_ID, ADMIN_ID)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(deleteAccount).not.toHaveBeenCalled();
    });

    it('lets the errors of deleteAccount through', async () => {
      const error = new ConflictException('Please finish your session first.');
      deleteAccount.mockRejectedValue(error);

      await expect(service.remove(ADMIN_ID, USER_ID)).rejects.toBe(error);
    });
  });
});
