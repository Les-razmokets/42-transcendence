import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { User, Prisma, ReservationStatus } from '../generated/prisma/client';
import { FRESH_SESSION_SEC, UserInfo } from './utils/users.struct';
import {
  ExportMyProfileCompleteInput,
  type Language,
  MyProfileWithMembershipsInput,
} from '@transcendence/shared';
import { UpdateMeDto, UsersCreationDto, UsersDeleteDto } from './dto/users.dto';
import { CasinoRole } from '../generated/prisma/client';
import { buildAnonymizedData } from './utils/anonymization.utils';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  DOMAIN_EVENTS,
  UserExportedEvent,
  UserUpdatedEvent,
  type UserDeletedEvent,
} from '../common/domain-events';
import {
  cancelUserReservations,
  type CancelledUserReservations,
} from '../reservations/utils/cancel-user-reservations';
import { Argon2Hasher } from '../auth/argon2-hasher.service';
import { VerifiedSession } from '../auth/utils/verified.session';

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
    private readonly hasher: Argon2Hasher,
  ) {}

  // finds a user from its email in the database, if it doesn't exist returns null.
  async findByEmail(email: string): Promise<User | null> {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
    });
    return user;
  }
  // finds a user from its id, if it doesnt exist, throws a notfound (404).
  async findById(id: string): Promise<User> {
    const user = await this.prisma.user.findUnique({
      where: { id },
    });
    if (!user) throw new NotFoundException(`User with ID ${id} not found`);
    return user;
  }
  // creates a user in the database, if there is a conflict (already used), throw an exception.
  async create(userData: UserInfo): Promise<User> {
    const normalizedEmail = userData.email.trim().toLowerCase();
    const normalizedPseudo = userData.pseudo.trim().toLowerCase();
    const normalizedData: UserInfo = {
      ...userData,
      email: normalizedEmail,
      pseudo: normalizedPseudo,
    };
    try {
      return await this.prisma.user.create({ data: normalizedData });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const info = error.meta as
          | {
              driverAdapterError?: {
                cause?: { constraint?: { index?: string } };
              };
            }
          | undefined;
        const target = info?.driverAdapterError?.cause?.constraint?.index;
        let field = 'Email or pseudo';
        if (target?.includes('email')) field = 'Email';
        else if (target?.includes('pseudo')) field = 'Pseudo';
        throw new ConflictException(`${field} already in use.`);
      }
      throw error;
    }
  }

  async me(id: string): Promise<MyProfileWithMembershipsInput> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        pseudo: true,
        firstName: true,
        lastName: true,
        phone: true,
        birthDate: true,
        role: true,
        createdAt: true,
        updatedAt: true,
        passwordHash: true,
        memberships: {
          where: { casino: { deletedAt: null } },
          orderBy: [{ casino: { name: 'asc' } }, { id: 'asc' }],
          select: {
            casinoId: true,
            role: true,
            casino: { select: { name: true } },
          },
        },
      },
    });
    if (!user) throw new NotFoundException();
    const { passwordHash, memberships, ...profile } = user;
    return {
      ...profile,
      hasPassword: passwordHash !== null,
      memberships: memberships.map((m) => ({
        casinoId: m.casinoId,
        casinoName: m.casino.name,
        role: m.role,
      })),
    };
  }

  async updatePasswordHash(id: string, newHash: string): Promise<void> {
    await this.prisma.user.update({
      where: { id },
      data: { passwordHash: newHash },
    });
  }

  // True if the user is OWNER of an open casino where nobody else is OWNER.
  // Deleting them would leave that casino without an owner, so deletion is blocked (409).
  // `client` lets deleteAccount run it inside its transaction.
  async hasSoleOwnerships(
    userId: string,
    client: Prisma.TransactionClient = this.prisma,
  ): Promise<boolean> {
    // One of MY owner memberships, in an open casino, whose casino has NO other owner.
    const soleMembership = await client.membership.findFirst({
      where: {
        userId,
        role: CasinoRole.OWNER,
        casino: {
          deletedAt: null,
          memberships: {
            none: {
              role: CasinoRole.OWNER,
              userId: {
                not: userId,
              },
            },
          },
        },
      },
      select: {
        id: true,
      },
    });
    return !!soleMembership;
  }

  // GDPR erasure: the row is kept (reservations and payments still point to it) but anonymized.
  // Everything in the database happens in one transaction: all of it or nothing.
  async deleteAccount(userId: string, language: Language): Promise<void> {
    // Filled inside the transaction, sent in the event after the commit.
    let ids: CancelledUserReservations = { cancelledIds: [], expiredIds: [] };
    let email: string;
    try {
      email = await this.prisma.$transaction(
        async (tx) => {
          const user = await tx.user.findUnique({ where: { id: userId } });
          if (!user || user.deletedAt) throw new NotFoundException();
          if (await this.hasSoleOwnerships(userId, tx))
            throw new ConflictException(
              'Sole owner of a casino. Appoint an other owner before deleting this account.',
            );

          // A player at a table right now: refuse rather than free the seat behind the floor's back.
          // Checked before any write, like the sole-owner check.
          const seated = await tx.reservation.findFirst({
            where: { userId, status: ReservationStatus.SEATED },
            select: { id: true },
          });
          if (seated)
            throw new ConflictException('Please finish your session first.');
          // All CONFIRMED -> CANCELLED (even past arrival, not checked in), PENDING_PAYMENT -> EXPIRED.
          // Stripe is handled after the commit.
          ids = await cancelUserReservations(tx, userId);
          await tx.membership.deleteMany({
            where: { userId },
          });
          // The 42 link (providerAccountId) identifies the person: removed.
          // A returning 42 login goes through the normal signup again.
          await tx.oAuthAccount.deleteMany({
            where: { userId },
          });
          // Placeholders from the @Anonymize fields of UsersCreationDto, pseudo included
          // (deleted-<id>: for a 42 account the pseudo is the 42 login, so it identifies the person).
          // passwordHash: null makes a password login impossible even if a deletedAt check is missed.
          await tx.user.update({
            where: { id: userId },
            data: {
              ...buildAnonymizedData(UsersCreationDto, userId),
              deletedAt: new Date(),
              passwordHash: null,
            },
          });
          // Read BEFORE anonymization: the confirmation email goes to the real address.
          return user.email;
        },
        // Serializable: two co-owners deleting at the same time can't both pass the sole-owner check.
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      // Postgres aborted the transaction because of a concurrent one (40001 /
      // 40P01). Nothing was written. Prisma reports it as P2034, or, when it
      // happens at COMMIT, as the raw adapter error.
      if (isWriteConflict(error)) throw new ConflictException('Please retry');
      throw error;
    }
    // After the commit only: listeners refund / cancel Stripe intents (payments) and close sockets (websockets).
    // An event instead of calling those services avoids a module import loop.
    this.events.emit(DOMAIN_EVENTS.USER_DELETED, {
      userId,
      ...ids,
      email,
      at: new Date(),
      language,
    } satisfies UserDeletedEvent);
  }

  // Confirmation before deletion. Account with a password: it must be sent and correct.
  // 42-only account (no password to ask): the login must be recent (iat, FRESH_SESSION_SEC).
  async verifyDeletion(
    userId: string,
    session: VerifiedSession,
    dto: UsersDeleteDto,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        deletedAt: true,
        passwordHash: true,
      },
    });
    if (!user || user.deletedAt) throw new NotFoundException();
    if (user.passwordHash) {
      if (!dto.password) {
        throw new ForbiddenException('Password required to delete.');
      }
      const isValid = await this.hasher.verify(dto.password, user.passwordHash);
      if (!isValid) {
        throw new ForbiddenException('Invalid password.');
      }
      return;
    }
    // iat is in seconds (JWT standard), Date.now() in milliseconds.
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (nowSeconds - session.iat > FRESH_SESSION_SEC) {
      throw new ForbiddenException('Session is too old, please log in again.');
    }
  }

  // GDPR access: the profile from me() + every reservation with its payment.
  // Kept apart from me(), which runs on every page load and must stay light.
  async exportMe(
    userId: string,
    language: Language,
  ): Promise<ExportMyProfileCompleteInput> {
    const user = await this.me(userId);
    // payment: true also loads the Stripe ids; exportMyProfileCompleteSchema strips them on the way out.
    const reservations = await this.prisma.reservation.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: {
        payment: true,
        id: true,
        userId: true,
        seatId: true,
        createdAt: true,
        arrivalAt: true,
        updatedAt: true,
        seatedAt: true,
        leftAt: true,
        cancelledAt: true,
        status: true,
      },
    });
    this.events.emit(DOMAIN_EVENTS.USER_EXPORTED, {
      userId,
      email: user.email,
      at: new Date(),
      language,
    } satisfies UserExportedEvent);
    return { ...user, reservations };
  }

  // GDPR rectification: names, pseudo and phone only (see UpdateMeDto). Returns the same shape as me().
  async updateMe(
    userId: string,
    dto: UpdateMeDto,
    language: Language,
  ): Promise<MyProfileWithMembershipsInput> {
    // @IsOptional (added by PartialType) lets null through: refuse it on NOT NULL columns.
    // phone: null is allowed on purpose (removes the number).
    if (dto.firstName === null || dto.lastName === null || dto.pseudo === null)
      throw new BadRequestException(
        'firstName, lastName and pseudo cannot be null.',
      );
    const updatableFields = [
      'firstName',
      'lastName',
      'phone',
      'pseudo',
    ] as const;
    const fields = updatableFields.filter((key) => dto[key] !== undefined);
    if (fields.length === 0)
      throw new BadRequestException('At least one field is required.');
    // No "is the pseudo free?" check first: another request could take it in between.
    // The unique constraint decides, and P2002 becomes a 409.
    // undefined fields are ignored by Prisma, so only what was sent changes.
    try {
      await this.prisma.user.update({
        where: { id: userId, deletedAt: null },
        data: {
          firstName: dto.firstName,
          lastName: dto.lastName,
          phone: dto.phone,
          pseudo: dto.pseudo,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002')
          throw new ConflictException('Pseudo already taken.');
        else if (error.code === 'P2025') throw new NotFoundException();
      }
      throw error;
    }
    const myProfile = await this.me(userId);
    this.events.emit(DOMAIN_EVENTS.USER_UPDATED, {
      userId,
      email: myProfile.email,
      fields,
      at: new Date(),
      language,
    } satisfies UserUpdatedEvent);
    return myProfile;
  }
}

// Reconnaît un conflit d'écriture entre transactions, qu'il vienne de Prisma
// (P2034) ou du driver Postgres.
function isWriteConflict(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError)
    return error.code === 'P2034';
  return (
    error instanceof Error &&
    error.name === 'DriverAdapterError' &&
    (error.cause as { kind?: string } | undefined)?.kind ===
      'TransactionWriteConflict'
  );
}
