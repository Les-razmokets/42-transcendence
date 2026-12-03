import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { WebsocketsGateway } from './websockets.gateway';
import { OnEvent } from '@nestjs/event-emitter';
import {
  DOMAIN_EVENTS,
  type SessionEndedEvent,
  type MembershipChangedEvent,
  type TableChangedEvent,
} from '../common/domain-events';
import { TablesService } from '../tables/tables.service';
import { tableSchema, WS_EVENTS } from '@transcendence/shared';
import { casinoStaffRoom, tableRoom, userRoom } from './utils/rooms';
import { UsersService } from '../users/users.service';
import { CasinosAccessService } from '../casinos/casinos-access.service';
import { CasinoRole } from '../generated/prisma/enums';

@Injectable()
export class WebsocketsListener {
  constructor(
    private readonly gateway: WebsocketsGateway,
    private readonly tables: TablesService,
    private readonly users: UsersService,
    private readonly casinoAccess: CasinosAccessService,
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

  private async hasStaffAccess(
    userId: string,
    casinoId: string,
  ): Promise<boolean> {
    try {
      const user = await this.users.findById(userId);
      if (user.deletedAt) return false;
      await this.casinoAccess.assertAccess(user, casinoId, CasinoRole.FLOOR);
      return true;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof ForbiddenException
      )
        return false;
      throw error;
    }
  }

  @OnEvent(DOMAIN_EVENTS.MEMBERSHIP_CHANGED)
  async onMembershipChanged(event: MembershipChangedEvent): Promise<void> {
    try {
      const staffRoom = casinoStaffRoom(event.casinoId);
      const sockets = (
        await this.gateway.server.in(userRoom(event.userId)).fetchSockets()
      ).filter((socket) => socket.rooms.has(staffRoom));
      if (sockets.length === 0) return;
      if (await this.hasStaffAccess(event.userId, event.casinoId)) return;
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

  @OnEvent(DOMAIN_EVENTS.CASINO_DAY_RESET)
  onDayReset() {
    try {
      this.gateway.server.emit(WS_EVENTS.CASINO_DAY_RESET);
    } catch (error) {
      this.logger.error('Day reset on casinos failed.', error);
    }
  }

  private removeTable(tableId: string, casinoId: string) {
    try {
      this.gateway.server
        .to(tableRoom(tableId))
        .to(casinoStaffRoom(casinoId))
        .emit(WS_EVENTS.TABLE_REMOVED, { tableId });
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
}
