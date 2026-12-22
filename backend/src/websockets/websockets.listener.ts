import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { WebsocketsGateway } from './websockets.gateway';
import { OnEvent } from '@nestjs/event-emitter';
import {
  DOMAIN_EVENTS,
  type SessionEndedEvent,
  type MembershipChangedEvent,
  type TableChangedEvent,
  type UserDeletedEvent,
  type UserRoleChangedEvent,
} from '../common/domain-events';
import { TablesService } from '../tables/tables.service';
import { tableSchema, WS_EVENTS } from '@transcendence/shared';
import {
  casinoIdOfStaffRoom,
  casinoStaffRoom,
  lobbyRoom,
  tableRoom,
  userRoom,
} from './utils/rooms';
import { WsStaffAccessService } from './websockets.staff-access.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ReservationsChangedEvent } from '../common/domain-events';

@Injectable()
export class WebsocketsListener {
  constructor(
    private readonly gateway: WebsocketsGateway,
    private readonly tables: TablesService,
    private readonly staffAccess: WsStaffAccessService,
    private readonly prisma: PrismaService,
  ) {}
  private readonly logger: Logger = new Logger(WebsocketsListener.name);

  @OnEvent(DOMAIN_EVENTS.TABLE_CHANGED)
  async onTableChanged(event: TableChangedEvent): Promise<void> {
    try {
      const table = await this.tables.findById(event.casinoId, event.tableId);
      const parsed = tableSchema.safeParse(table);
      if (!parsed.success) {
        return this.logger.error(
          `Table=${event.tableId} is not correctly formatted`,
          parsed.error,
        );
      }
      this.gateway.server
        .to(tableRoom(event.tableId))
        .to(casinoStaffRoom(event.casinoId))
        .emit(WS_EVENTS.TABLE_STATE, parsed.data);
      this.gateway.server
        .to(lobbyRoom())
        .emit(WS_EVENTS.LOBBY_TABLE, parsed.data);
    } catch (error) {
      if (error instanceof NotFoundException) {
        this.removeTable(event.tableId, event.casinoId);
      } else {
        this.logger.error(
          `Event on table=${event.tableId} in casino=${event.casinoId} failed.`,
          error,
        );
      }
    }
  }

  // Issue 7: a membership changed (added, role changed, removed). Re-check, never
  // kick directly: a global ADMIN who loses his membership keeps the room.
  // - Only THIS user's sockets that ARE in THIS staff room are concerned. Socket.IO
  //   has no "room A AND room B" (to(a).to(b) is a union), hence the fetch of the
  //   user's sockets + filter on socket.rooms. None concerned: no DB read at all.
  // - Refused: each one gets staff:revoked { casinoId } and THEN leaves the room
  //   (tell, then take out, like table:removed). Sockets stay connected and keep
  //   their other rooms.
  // - Any failure is logged, nobody is revoked, nothing is thrown (the emit comes
  //   from an HTTP request that already succeeded).
  @OnEvent(DOMAIN_EVENTS.MEMBERSHIP_CHANGED)
  async onMembershipChanged(event: MembershipChangedEvent): Promise<void> {
    try {
      const staffRoom = casinoStaffRoom(event.casinoId);
      const sockets = (
        await this.gateway.server.in(userRoom(event.userId)).fetchSockets()
      ).filter((socket) => socket.rooms.has(staffRoom));
      if (sockets.length === 0) return;
      if (await this.staffAccess.hasStaffAccess(event.userId, event.casinoId))
        return;
      for (const socket of sockets) {
        socket.emit(WS_EVENTS.STAFF_REVOKED, { casinoId: event.casinoId });
        socket.leave(staffRoom);
      }
    } catch (error) {
      this.logger.error(
        `Event on user=${event.userId} in casino=${event.casinoId} failed.`,
        error,
      );
    }
  }

  // The global role changed (PATCH /api/admin/users/:id). An ADMIN may be in the staff
  // room of any casino: re-check each staff room his sockets are in, with the same
  // rule as a membership change. A demoted ADMIN who is still a member of a casino
  // keeps that room. The Set avoids checking a casino once per tab.
  @OnEvent(DOMAIN_EVENTS.USER_ROLE_CHANGED)
  async onUserRoleChanged(event: UserRoleChangedEvent): Promise<void> {
    try {
      const sockets = await this.gateway.server
        .in(userRoom(event.userId))
        .fetchSockets();
      const casinoIds = new Set<string>();
      for (const socket of sockets) {
        for (const room of socket.rooms) {
          const casinoId = casinoIdOfStaffRoom(room);
          if (casinoId) casinoIds.add(casinoId);
        }
      }
      for (const casinoId of casinoIds) {
        await this.onMembershipChanged({ casinoId, userId: event.userId });
      }
    } catch (error) {
      this.logger.error(`Role change of user=${event.userId} failed.`, error);
    }
  }

  // Issue 7: logout. Disconnects the sockets of THIS session only: same user AND
  // same sessionId (the JWT jti). Every tab of the browser shares the cookie, so
  // they all go; the user's other devices have another jti and stay. The client
  // sees 'io server disconnect', like an expired session. No DB read needed.
  @OnEvent(DOMAIN_EVENTS.SESSION_ENDED)
  async onSessionEnded(event: SessionEndedEvent): Promise<void> {
    try {
      const sockets = (
        await this.gateway.server.in(userRoom(event.userId)).fetchSockets()
      ).filter((socket) => socket.data.user.sessionId === event.sessionId);
      for (const socket of sockets) {
        socket.disconnect();
      }
    } catch (error) {
      this.logger.error(
        `SessionId=${event.sessionId} of user=${event.userId} failed to end`,
        error,
      );
    }
  }

  @OnEvent(DOMAIN_EVENTS.USER_DELETED)
  async onUserDeleted(event: UserDeletedEvent): Promise<void> {
    // Account deleted: close every open socket of this user (all tabs, all devices).
    // A reconnect is refused at the handshake, since the session now points to a deleted user.
    try {
      const sockets = await this.gateway.server
        .in(userRoom(event.userId))
        .fetchSockets();
      for (const socket of sockets) {
        socket.disconnect();
      }
    } catch (error) {
      this.logger.error(`Removing user=${event.userId} failed to end.`, error);
    }
    await this.broadcastTablesByReservationIds([
      ...event.cancelledIds,
      ...event.expiredIds,
    ]);
  }

  @OnEvent(DOMAIN_EVENTS.CASINO_DAY_RESET)
  onDayReset() {
    try {
      this.gateway.server.emit(WS_EVENTS.CASINO_DAY_RESET);
    } catch (error) {
      this.logger.error('Day reset on casinos failed.', error);
    }
  }

  // Des réservations ont changé : prévient le staff des casinos concernés de
  // recharger ses statistiques, puis rediffuse les tables touchées.
  @OnEvent(DOMAIN_EVENTS.RESERVATIONS_CHANGED)
  async onReservationsChanged(event: ReservationsChangedEvent): Promise<void> {
    try {
      const casinos = await this.prisma.casino.findMany({
        where: {
          tables: {
            some: {
              seats: {
                some: {
                  reservations: { some: { id: { in: event.reservationIds } } },
                },
              },
            },
          },
        },
        select: { id: true },
      });

      for (const casino of casinos) {
        this.gateway.server
          .to(casinoStaffRoom(casino.id))
          .emit(WS_EVENTS.STATS_CHANGED, { casinoId: casino.id });
      }
    } catch (error) {
      this.logger.error('Stats signal failed.', error);
    }
    await this.broadcastTablesByReservationIds(event.reservationIds);
  }

  private removeTable(tableId: string, casinoId: string) {
    try {
      this.gateway.server
        .to(tableRoom(tableId))
        .to(casinoStaffRoom(casinoId))
        .emit(WS_EVENTS.TABLE_REMOVED, { tableId });
      this.gateway.server
        .to(lobbyRoom())
        .emit(WS_EVENTS.LOBBY_TABLE_REMOVED, { tableId });
      this.gateway.server
        .in(tableRoom(tableId))
        .socketsLeave(tableRoom(tableId));
    } catch (error) {
      this.logger.error(
        `Removing table=${tableId} from casino=${casinoId} failed.`,
        error,
      );
    }
  }

  // Retrouve les tables liées à ces réservations et rediffuse leur état. Les
  // tables et casinos supprimés sont ignorés.
  private async broadcastTablesByReservationIds(reservationIds: string[]) {
    if (reservationIds.length === 0) return;
    try {
      const tables = await this.prisma.pokerTable.findMany({
        where: {
          deletedAt: null,
          casino: { deletedAt: null },
          seats: {
            some: { reservations: { some: { id: { in: reservationIds } } } },
          },
        },
        select: { id: true, casinoId: true },
      });
      await Promise.all(
        tables.map((table) =>
          this.onTableChanged({ tableId: table.id, casinoId: table.casinoId }),
        ),
      );
    } catch (error) {
      this.logger.error('Table refresh after reservations failed.', error);
    }
  }
}
