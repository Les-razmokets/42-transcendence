import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AdminUsersPageInput } from '@transcendence/shared';
import { Prisma, User } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AdminUserUpdateDto } from '../dto/admin-users.dto';
import { UsersService } from '../users.service';

type AdminUserRow = Omit<User, 'passwordHash'>;

@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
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

    try {
      return await this.prisma.user.update({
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
  }

  async remove(adminId: string, id: string): Promise<void> {
    if (id === adminId) {
      throw new ConflictException('You cannot delete your own account here.');
    }
    await this.usersService.deleteAccount(id);
  }
}
