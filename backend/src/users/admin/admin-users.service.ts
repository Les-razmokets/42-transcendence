import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AdminUsersPageInput } from '@transcendence/shared';
import {
  DOMAIN_EVENTS,
  type UserRoleChangedEvent,
  type UserUpdatedByAdminEvent,
} from '../../common/domain-events';
import { Prisma, User } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AdminUserUpdateDto } from '../dto/admin-users.dto';
import { UsersService } from '../users.service';

type AdminUserRow = Omit<User, 'passwordHash'>;

// Every field an admin can change (AdminUserUpdateDto): the email names the ones sent.
const ADMIN_UPDATABLE_FIELDS = [
  'firstName',
  'lastName',
  'phone',
  'role',
] as const;

@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
    private readonly events: EventEmitter2,
  ) {}

  async list(
    page = 1,
    limit = 20,
    search?: string,
  ): Promise<AdminUsersPageInput> {
    const skip = (page - 1) * limit;

    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      ...(search
        ? {
            OR: [
              { pseudo: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [items, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        omit: { passwordHash: true },
        skip,
        take: limit,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items,
      total,
      page,
      limit,
    };
  }

  async findOne(id: string): Promise<AdminUserRow> {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null },
      omit: { passwordHash: true },
    });

    if (!user) {
      throw new NotFoundException();
    }

    return user;
  }

  async update(
    adminId: string,
    id: string,
    dto: AdminUserUpdateDto,
  ): Promise<AdminUserRow> {
    const hasDefinedField = Object.values(dto).some(
      (value) => value !== undefined,
    );
    if (!hasDefinedField) {
      throw new BadRequestException('At least one field is required.');
    }

    if (dto.firstName === null || dto.lastName === null || dto.role === null) {
      throw new BadRequestException(
        'firstName, lastName and role cannot be null.',
      );
    }

    if (id === adminId && dto.role !== undefined) {
      throw new ConflictException('You cannot change your own role.');
    }

    let user: AdminUserRow;
    try {
      user = await this.prisma.user.update({
        where: { id, deletedAt: null },
        data: {
          firstName: dto.firstName,
          lastName: dto.lastName,
          phone: dto.phone,
          role: dto.role,
        },
        omit: { passwordHash: true },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        throw new NotFoundException();
      }
      throw error;
    }

    // After the write: the listener re-reads the role from the database.
    if (dto.role !== undefined) {
      this.events.emit(DOMAIN_EVENTS.USER_ROLE_CHANGED, {
        userId: id,
      } satisfies UserRoleChangedEvent);
    }

    // After the write: email to the user, always in English (#16). Also sent when an
    // admin edits their own account. !== undefined: phone: null (number removed) counts.
    const fields = ADMIN_UPDATABLE_FIELDS.filter(
      (key) => dto[key] !== undefined,
    );
    this.events.emit(DOMAIN_EVENTS.USER_UPDATED_BY_ADMIN, {
      userId: user.id,
      email: user.email,
      fields,
      at: new Date(),
    } satisfies UserUpdatedByAdminEvent);
    return user;
  }

  async remove(adminId: string, id: string): Promise<void> {
    if (id === adminId) {
      throw new ConflictException('You cannot delete your own account here.');
    }
    // Always in English, written out like adminUpdatedEmail (not DEFAULT_LANGUAGE,
    // which may change): the request comes from the admin, whose language says
    // nothing about the user's (ticket #16).
    await this.usersService.deleteAccount(id, 'en');
  }
}
