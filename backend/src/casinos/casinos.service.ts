import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CasinoInfo } from './utils/casinos.struct';
import { Casino, Prisma } from '../generated/prisma/client';
import { ReservationStatus, SeatStatus } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { ConflictException } from '@nestjs/common';
import { CasinosCreationDto, CasinosUpdateDto } from './dto/casinos.dto';
import { DOMAIN_EVENTS, TableChangedEvent } from '../common/domain-events';

const ACTIVE_RESERVATION_STATUSES = [
  ReservationStatus.PENDING_PAYMENT,
  ReservationStatus.CONFIRMED,
  ReservationStatus.SEATED,
];

/**
 * Service handling business logic for casino management in NestJS.
 * Communicates with the database via Prisma to perform CRUD operations with
 * soft-delete checks, error handling for uniqueness conflicts, and validation.
 *
 * Methods:
 * - listActiveCasinos: Retrieves up to 50 active (non-deleted) casinos ordered by name.
 * - findActiveCasino: Finds a single active casino by ID or throws a `NotFoundException`.
 * - updateCasino: Updates casino details with validation for empty payloads and Prisma P2025 error handling.
 * - createCasino: Creates a new casino and handles Prisma P2002 uniqueness violation errors.
 * - deleteCasino: Soft-deletes a casino and its tables, 409 while a seat is in use.
 */
@Injectable()
export class CasinosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
  ) {}

  async listActiveCasinos(
    page: number = 1,
    limit: number = 20,
  ): Promise<CasinoInfo[]> {
    const validLimit = Math.min(Math.max(limit, 1), 100);
    const validPage = Math.max(page, 1);
    const skip = (validPage - 1) * validLimit;
    const casinos = await this.prisma.casino.findMany({
      where: { deletedAt: null },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      skip: skip,
      take: validLimit,
      select: {
        id: true,
        name: true,
        city: true,
        address: true,
      },
    });
    return casinos;
  }

  async findActiveCasino(id: string): Promise<CasinoInfo> {
    const casino = await this.prisma.casino.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        name: true,
        city: true,
        address: true,
      },
    });
    if (!casino) throw new NotFoundException();
    return casino;
  }

  private casinoConflict(error: unknown) {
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
      let field = 'Name or address';
      if (target?.includes('name')) field = 'name';
      else if (target?.includes('address')) field = 'address';
      throw new ConflictException(`${field} already in use.`);
    }
  }

  async updateCasino(
    casinoId: string,
    dto: CasinosUpdateDto,
  ): Promise<CasinoInfo> {
    if (
      dto.address === undefined &&
      dto.city === undefined &&
      dto.name === undefined
    )
      throw new BadRequestException();
    try {
      return await this.prisma.casino.update({
        where: { id: casinoId, deletedAt: null },
        data: { name: dto.name, city: dto.city, address: dto.address },
        select: { id: true, name: true, city: true, address: true },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        throw new NotFoundException();
      }
      this.casinoConflict(error);
      throw error;
    }
  }

  async createCasino(dto: CasinosCreationDto): Promise<Casino> {
    try {
      return await this.prisma.casino.create({
        data: { name: dto.name, city: dto.city, address: dto.address },
      });
    } catch (error) {
      this.casinoConflict(error);
      throw error;
    }
  }

  // Suppression logique du casino et de ses tables. Les places sont
  // verrouillées comme dans ReservationsService.create : une réservation
  // concurrente est soit vue ici (409), soit refusée car le casino est supprimé.
  async deleteCasino(casinoId: string): Promise<void> {
    const tableIds = await this.prisma.$transaction(async (tx) => {
      const casino = await tx.casino.findFirst({
        where: { id: casinoId, deletedAt: null },
        select: {
          tables: { where: { deletedAt: null }, select: { id: true } },
        },
      });
      if (!casino) throw new NotFoundException();
      const ids = casino.tables.map((t) => t.id);
      if (ids.length > 0)
        await tx.$queryRaw`SELECT id FROM "Seat" WHERE "tableId" IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;

      const seatWhere = { tableId: { in: ids }, deletedAt: null };
      const occupied = await tx.seat.count({
        where: { ...seatWhere, status: SeatStatus.OCCUPIED },
      });
      if (occupied > 0)
        throw new ConflictException('A seat of the casino is occupied');
      const active = await tx.reservation.count({
        where: {
          seat: { tableId: { in: ids } },
          status: { in: ACTIVE_RESERVATION_STATUSES },
        },
      });
      if (active > 0)
        throw new ConflictException('The casino has an active reservation');

      const now = new Date();
      await tx.pokerTable.updateMany({
        where: { id: { in: ids } },
        data: { deletedAt: now },
      });
      const { count } = await tx.casino.updateMany({
        where: { id: casinoId, deletedAt: null },
        data: { deletedAt: now },
      });
      if (count === 0) throw new NotFoundException();
      return ids;
    });
    for (const tableId of tableIds)
      this.events.emit(DOMAIN_EVENTS.TABLE_CHANGED, {
        casinoId,
        tableId,
      } satisfies TableChangedEvent);
  }
}
