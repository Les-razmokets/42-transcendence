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

  // Liste paginée des comptes actifs, du plus récent au plus ancien. La
  // recherche porte sur le pseudo et l'email, sans tenir compte de la casse.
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

  // Renvoie un compte actif sans son mot de passe haché, sinon 404.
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

  // Modifie un utilisateur, sauf son propre rôle, et n'écrit que si un champ
  // change vraiment. Émet ensuite les événements de changement de rôle et de
  // profil.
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

    let result: {
      user: AdminUserRow;
      fields: (typeof ADMIN_UPDATABLE_FIELDS)[number][];
    };
    try {
      result = await this.prisma.$transaction(async (tx) => {
        const before = await tx.user.findFirst({
          where: { id, deletedAt: null },
          omit: { passwordHash: true },
        });
        if (!before) throw new NotFoundException();

        // Sent AND different from the database. phone: null on an empty number = no change.
        const fields = ADMIN_UPDATABLE_FIELDS.filter(
          (key) => dto[key] !== undefined && dto[key] !== before[key],
        );
        if (fields.length === 0) return { user: before, fields };

        const user = await tx.user.update({
          // deletedAt: null again: a deletion may have landed since the read
          where: { id, deletedAt: null },
          data: {
            firstName: dto.firstName,
            lastName: dto.lastName,
            phone: dto.phone,
            role: dto.role,
          },
          omit: { passwordHash: true },
        });
        return { user, fields };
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

    const { user, fields } = result;
    // Nothing really changed: no write, no event, no email.
    if (fields.length === 0) return user;

    // After the commit: the listener re-reads the role from the database.
    if (fields.includes('role')) {
      this.events.emit(DOMAIN_EVENTS.USER_ROLE_CHANGED, {
        userId: id,
      } satisfies UserRoleChangedEvent);
    }

    // After the commit: email to the user, always in English (#16), changed fields only.
    this.events.emit(DOMAIN_EVENTS.USER_UPDATED_BY_ADMIN, {
      userId: user.id,
      email: user.email,
      fields,
      at: new Date(),
    } satisfies UserUpdatedByAdminEvent);
    return user;
  }

  // Supprime le compte d'un autre utilisateur ; un admin ne peut pas supprimer
  // le sien ici.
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
