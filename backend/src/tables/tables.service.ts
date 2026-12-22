import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../generated/prisma/client';
import { CreateTableDto } from './dto/create-table.dto';
import { TableStateDto } from './dto/table-state.dto';
import { PutTableDto } from './dto/put-table.dto';
import { SeatStatusDto } from './dto/seat-status.dto';
import {
  PokerVariant,
  SeatStatus,
  ReservationStatus,
  TableStatus,
} from '../generated/prisma/enums';
import { casinoDay } from '../reservations/casino-day';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DOMAIN_EVENTS, TableChangedEvent } from '../common/domain-events';
import { withReservedSeats } from '../reservations/utils/reserved-seats';

const tableWithSeats = {
  seats: { where: { deletedAt: null }, orderBy: { seatNumber: 'asc' } },
} satisfies Prisma.PokerTableInclude;

const WALK_IN_GUARD_MS = 2 * 60 * 60 * 1000;
const WALK_IN_LATE_MS = 30 * 60 * 1000;

// Une réservation dans un de ces statuts tient encore sa place.
const ACTIVE_RESERVATION_STATUSES = [
  ReservationStatus.PENDING_PAYMENT,
  ReservationStatus.CONFIRMED,
  ReservationStatus.SEATED,
];

@Injectable()
export class TablesService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly events: EventEmitter2,
  ) {}
  // Crée une table avec ses places numérotées à partir de 1, après avoir validé
  // les blinds et le nombre de places.
  async create(casinoId: string, dto: CreateTableDto) {
    this.assertValidBlinds(dto.smallBlind, dto.bigBlind);
    this.assertValidSeats(dto.variant, dto.maxSeats);

    let table: Prisma.PokerTableGetPayload<{ include: typeof tableWithSeats }>;
    try {
      table = await this.prismaService.pokerTable.create({
        data: {
          ...dto,
          seats: {
            createMany: {
              data: Array.from({ length: dto.maxSeats }, (_, i) => ({
                seatNumber: i + 1,
              })),
            },
          },
          casinoId,
        },
        include: tableWithSeats,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        throw new BadRequestException('casinoId does not match any casino');
      }
      throw error;
    }
    const [withReserved] = await withReservedSeats(this.prismaService, [
      table,
    ]);
    this.emitTableChanged(casinoId, table.id);
    return withReserved;
  }

  // Renvoie une table avec ses places et leur état réservé ou non.
  async findById(casinoId: string, id: string) {
    const table = await this.findTable(casinoId, id);
    const [withReserved] = await withReservedSeats(this.prismaService, [table]);
    return withReserved;
  }

  // Cherche une table non supprimée dans ce casino, sinon 404.
  private async findTable(casinoId: string, id: string) {
    const table = await this.prismaService.pokerTable.findUnique({
      where: { id, deletedAt: null, casinoId, casino: { deletedAt: null } },
      include: tableWithSeats,
    });
    if (!table) {
      throw new NotFoundException(`Table with ID ${id} not found`);
    }
    return table;
  }

  // Liste les tables non supprimées du casino par ordre alphabétique, avec
  // l'état réservé des places.
  async findAll(casinoId: string) {
    const tables = await this.prismaService.pokerTable.findMany({
      where: { deletedAt: null, casinoId, casino: { deletedAt: null } },
      orderBy: { name: 'asc' },
      include: tableWithSeats,
    });
    return withReservedSeats(this.prismaService, tables);
  }

  // Met à jour la table et ajoute ou retire des places si maxSeats change.
  // Refuse (409) de retirer une place occupée ou réservée.
  async updateTable(casinoId: string, id: string, dto: PutTableDto) {
    const table = await this.findTable(casinoId, id);
    this.assertValidBlinds(dto.smallBlind, dto.bigBlind);
    this.assertValidSeats(dto.variant, dto.maxSeats);

    const updated = await this.prismaService.$transaction(async (tx) => {
      const { count } = await tx.pokerTable.updateMany({
        where: { id, deletedAt: null, maxSeats: table.maxSeats },
        data: { maxSeats: dto.maxSeats },
      });
      if (count === 0) {
        throw new ConflictException(
          'The table has been changed in the meantime',
        );
      }
      if (dto.maxSeats < table.maxSeats) {
        const removed = {
          tableId: id,
          deletedAt: null,
          seatNumber: { gt: dto.maxSeats },
        };
        await this.lockSeats(tx, id, dto.maxSeats);
        const occupied = await tx.seat.count({
          where: { ...removed, status: SeatStatus.OCCUPIED },
        });
        if (occupied > 0) {
          throw new ConflictException('A removed seat is occupied');
        }
        await this.assertNoUpcomingReservations(
          tx,
          { tableId: id, seatNumber: { gt: dto.maxSeats } },
          'A removed seat has an upcoming reservation',
        );
        await tx.seat.updateMany({
          where: removed,
          data: { deletedAt: new Date() },
        });
      } else if (dto.maxSeats > table.maxSeats) {
        await tx.seat.updateMany({
          where: {
            tableId: id,
            seatNumber: { gt: table.maxSeats, lte: dto.maxSeats },
          },
          data: { deletedAt: null, status: SeatStatus.FREE },
        });
        await tx.seat.createMany({
          data: Array.from(
            { length: dto.maxSeats - table.maxSeats },
            (_, i) => ({
              tableId: id,
              seatNumber: table.maxSeats + 1 + i,
            }),
          ),
          skipDuplicates: true,
        });
      }
      return tx.pokerTable.update({
        where: { id },
        data: dto,
        include: tableWithSeats,
      });
    });
    const [withReserved] = await withReservedSeats(this.prismaService, [
      updated,
    ]);
    this.emitTableChanged(casinoId, id);
    return withReserved;
  }

  // Suppression logique de la table, refusée (409) si une place est occupée ou
  // réservée.
  async deleteTable(casinoId: string, id: string) {
    await this.findTable(casinoId, id);
    await this.prismaService.$transaction(async (tx) => {
      await this.lockSeats(tx, id);
      const occupied = await tx.seat.count({
        where: { tableId: id, deletedAt: null, status: SeatStatus.OCCUPIED },
      });
      if (occupied > 0) {
        throw new ConflictException('A seat of the table is occupied');
      }
      await this.assertNoUpcomingReservations(
        tx,
        { tableId: id },
        'The table has an upcoming reservation',
      );
      const { count } = await tx.pokerTable.updateMany({
        where: { id, deletedAt: null, casinoId },
        data: { deletedAt: new Date() },
      });
      if (count === 0) {
        throw new NotFoundException(`Table with ID ${id} not found`);
      }
    });
    this.emitTableChanged(casinoId, id);
  }

  // Met à jour l'état en direct de la table, et date le montant sur la table
  // s'il est fourni.
  async updateState(casinoId: string, id: string, dto: TableStateDto) {
    await this.findTable(casinoId, id);
    const now = new Date();
    const table = await this.prismaService.pokerTable.update({
      where: { id },
      data: {
        ...dto,
        ...(dto.moneyOnTable !== undefined && { moneyUpdatedAt: now }),
      },
      include: tableWithSeats,
    });
    const [withReserved] = await withReservedSeats(this.prismaService, [table]);
    this.emitTableChanged(casinoId, id);
    return withReserved;
  }

  // Occupe ou libère une place pour un joueur sans réservation. Refuse (409) si
  // une réservation proche bloque la place ou si un joueur avec réservation y
  // est assis.
  async updateSeat(
    casinoId: string,
    tableId: string,
    seatNumber: number,
    dto: SeatStatusDto,
  ) {
    const table = await this.findTable(casinoId, tableId);
    if (dto.status === SeatStatus.OCCUPIED && table.status !== TableStatus.OPEN)
      throw new ConflictException('This table is not open');
    const updated = await this.prismaService.$transaction(async (tx) => {
      const seat = await tx.seat.findUnique({
        where: { tableId_seatNumber: { tableId, seatNumber } },
      });
      const now = Date.now();
      if (!seat || seat.deletedAt !== null)
        throw new NotFoundException(`Seat ${seatNumber} not found`);
      if (dto.status === SeatStatus.FREE) {
        await tx.seat.update({
          where: { id: seat.id },
          data: { status: SeatStatus.FREE },
        });
        const reservationCount = await tx.reservation.count({
          where: { seatId: seat.id, status: ReservationStatus.SEATED },
        });
        if (reservationCount > 0)
          throw new ConflictException(
            'Seat has a SEATED reservation, use leave to free it',
          );
      } else if (dto.status === SeatStatus.OCCUPIED) {
        const reservationCount = await tx.reservation.count({
          where: {
            seatId: seat.id,
            status: {
              in: [
                ReservationStatus.CONFIRMED,
                ReservationStatus.PENDING_PAYMENT,
              ],
            },
            arrivalAt: {
              gte: new Date(now - WALK_IN_LATE_MS),
              lt: new Date(now + WALK_IN_GUARD_MS),
            },
          },
        });
        if (reservationCount > 0) {
          throw new ConflictException(
            'Seat is reserved within the next 2 hours',
          );
        }
        await tx.seat.update({
          where: { id: seat.id },
          data: { status: SeatStatus.OCCUPIED },
        });
      }
      return tx.pokerTable.findUniqueOrThrow({
        where: { id: tableId },
        include: tableWithSeats,
      });
    });
    const [withReserved] = await withReservedSeats(this.prismaService, [
      updated,
    ]);
    this.emitTableChanged(casinoId, tableId);
    return withReserved;
  }

  // Verrouille les places de la table (numéro > afterSeatNumber) jusqu'au
  // commit. ReservationsService.create verrouille aussi sa place : une
  // réservation et un retrait de place ne peuvent pas se croiser.
  private async lockSeats(
    tx: Prisma.TransactionClient,
    tableId: string,
    afterSeatNumber = 0,
  ) {
    await tx.$queryRaw`SELECT id FROM "Seat" WHERE "tableId" = ${tableId} AND "seatNumber" > ${afterSeatNumber} FOR UPDATE`;
  }

  // Signale que la table a changé, pour rafraîchir les clients WebSocket.
  private emitTableChanged(casinoId: string, tableId: string) {
    this.events.emit(DOMAIN_EVENTS.TABLE_CHANGED, {
      casinoId,
      tableId,
    } satisfies TableChangedEvent);
  }

  // 409 si une des places visées a une réservation active pour la journée
  // casino en cours ou une suivante.
  private async assertNoUpcomingReservations(
    client: Prisma.TransactionClient,
    seatWhere: Prisma.SeatWhereInput,
    message: string,
  ) {
    const reservations = await client.reservation.findMany({
      where: {
        seat: seatWhere,
        status: { in: ACTIVE_RESERVATION_STATUSES },
      },
      select: { arrivalAt: true },
    });
    const today = casinoDay(new Date());
    if (reservations.some((r) => casinoDay(r.arrivalAt) >= today)) {
      throw new ConflictException(message);
    }
  }

  // Refuse (400) une big blind plus petite que la small blind.
  private assertValidBlinds(smallBlind: number, bigBlind: number) {
    if (bigBlind < smallBlind) {
      throw new BadRequestException(
        'bigBlind must be greater than or equal to smallBlind',
      );
    }
  }

  // Refuse (400) plus de 8 places sur une table d'Omaha.
  private assertValidSeats(variant: PokerVariant, maxSeats: number) {
    if (variant === PokerVariant.OMAHA && maxSeats > 8) {
      throw new BadRequestException(
        'invalid number of seats for OMAHA poker variant (max = 8)',
      );
    }
  }
}
