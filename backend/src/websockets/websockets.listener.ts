import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { WebsocketsGateway } from './websockets.gateway';
import { OnEvent } from '@nestjs/event-emitter';
import { DOMAIN_EVENTS, type TableChangedEvent } from '../common/domain-events';
import { TablesService } from '../tables/tables.service';
import { tableSchema, WS_EVENTS } from '@transcendence/shared';
import { casinoStaffRoom, tableRoom } from './utils/rooms';

@Injectable()
export class WebsocketsListener {
  constructor(
    private readonly gateway: WebsocketsGateway,
    private readonly tables: TablesService,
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
