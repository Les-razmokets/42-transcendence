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
const stub = (value: unknown): Stub =>
  jest.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue(value);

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
    // Array form of $transaction: the queries are already started, wait for all
    const $transaction = jest.fn((ops: Promise<unknown>[]) => Promise.all(ops));

    const moduleRef = await Test.createTestingModule({
      providers: [
        AdminUsersService,
        {
          provide: PrismaService,
          useValue: {
            user: { findMany, count, findFirst, update },
            $transaction,
          },
        },
        { provide: UsersService, useValue: { deleteAccount } },
        { provide: EventEmitter2, useValue: { emit } },
      ],
    }).compile();

    service = moduleRef.get(AdminUsersService);
  });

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
    it('is emitted once, with the user id only, AFTER the write', async () => {
      emit.mockImplementation(() => {
        expect(update).toHaveBeenCalledTimes(1);
      });
      await service.update(ADMIN_ID, USER_ID, dto({ role: 'USER' }));

      expect(emit.mock.calls).toEqual([
        [DOMAIN_EVENTS.USER_ROLE_CHANGED, { userId: USER_ID }],
      ]);
    });

    it('is not emitted when the role is not part of the update', async () => {
      await service.update(ADMIN_ID, USER_ID, dto({ firstName: 'Jane' }));

      expect(emit).not.toHaveBeenCalled();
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
