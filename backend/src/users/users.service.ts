import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { User, Prisma } from '../generated/prisma/client';
import { FRESH_SESSION_SEC, UserInfo } from './utils/users.struct';
import { ExportMyProfileComplete, ExportMyProfileCompleteInput, MyProfileWithMembershipsInput } from '@transcendence/shared';
import { UpdateMeDto, UsersCreationDto, UsersDeleteDto } from './dto/users.dto';
import { CasinoRole } from '../generated/prisma/client';
import { buildAnonymizedData } from './utils/anonymization.utils';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DOMAIN_EVENTS, type UserDeletedEvent } from '../common/domain-events';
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

  async hasSoleOwnerships(userId: string, client: Prisma.TransactionClient = this.prisma): Promise<boolean> {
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

  async deleteAccount(userId: string): Promise<void> {
    let ids: CancelledUserReservations = { cancelledIds: [], expiredIds: [] };
    try {
      await this.prisma.$transaction(
        async (tx) => {
          const user = await tx.user.findUnique({ where: { id: userId } });
          if (!user || user.deletedAt) throw new NotFoundException();

          if (await this.hasSoleOwnerships(userId, tx))
            throw new ConflictException('Sole owner of a casino. Appoint an other owner before deleting this account.');
          ids = await cancelUserReservations(tx, userId);
          await tx.membership.deleteMany({
            where: { userId },
          });
          await tx.user.update({
            where: { id: userId },
            data: {
              ...buildAnonymizedData(UsersCreationDto, userId),
              deletedAt: new Date(),
              passwordHash: null,
            },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034')
        throw new ConflictException('Please retry');
      throw error;
    }
    this.events.emit(DOMAIN_EVENTS.USER_DELETED, {
      userId,
      ...ids,
    } satisfies UserDeletedEvent);
  }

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
      }
    });
    if (!user || user.deletedAt)
      throw new NotFoundException();
    if (user.passwordHash) {
      if (!dto.password) {
        throw new ForbiddenException('Password required to delete.');
      }
      const isValid = await this.hasher.verify(dto.password, user.passwordHash);
      if (!isValid) {
        throw new ForbiddenException('Invalid password.');
      }
      return ;
    }
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (nowSeconds - session.iat > FRESH_SESSION_SEC) {
      throw new ForbiddenException('Session is too old, please log in again.');
    }
  }

  async exportMe(userId: string): Promise<ExportMyProfileCompleteInput> {
    const user = await this.me(userId);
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
    return { ...user, reservations };
  }

  async updateMe(userId: string, dto: UpdateMeDto): Promise<MyProfileWithMembershipsInput> {
    // @IsOptional laisse passer null : on le refuse sur les champs NOT NULL.
    // phone: null est accepté exprès (supprimer son numéro).
    if (dto.firstName === null || dto.lastName === null || dto.pseudo === null)
      throw new BadRequestException('firstName, lastName and pseudo cannot be null.');
    if (
      dto.firstName === undefined &&
      dto.lastName === undefined &&
      dto.pseudo === undefined &&
      dto.phone === undefined
    )
      throw new BadRequestException('At least one field is required.');
    try {
      await this.prisma.user.update({
        where: { id: userId, deletedAt: null },
        data: { firstName: dto.firstName, lastName: dto.lastName, phone: dto.phone, pseudo: dto.pseudo },
      })
      return await this.me(userId);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') throw new ConflictException('Pseudo already taken.');
        else if (error.code === 'P2025') throw new NotFoundException();
      }
      throw error;
    }
  }
}
