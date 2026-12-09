import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import { DOMAIN_EVENTS, type UserDeletedEvent } from "../common/domain-events";
import { PaymentsService } from "./payments.service";

@Injectable()
export class PaymentsListener {
  constructor(
    private readonly payments: PaymentsService,
  ) {}
  private readonly logger: Logger = new Logger(PaymentsListener.name);
  
  @OnEvent(DOMAIN_EVENTS.USER_DELETED)
  async onUserDeleted(event: UserDeletedEvent): Promise<void> {
    // Un échec par réservation : on logue et on continue avec les autres.
    // PaymentsScheduler.handleOrphanRefunds réessaiera les remboursements ratés.
    for (const reservationId of event.cancelledIds) {
      try {
        await this.payments.refundIfOrphan({ reservationId });
      } catch (error) {
        this.logger.error(
          `Refunding reservation=${reservationId} of deleted user=${event.userId} failed.`,
          error,
        );
      }
    }
    if (event.expiredIds.length === 0) return;
    try {
      await this.payments.cancelIntents(event.expiredIds);
    } catch (error) {
      this.logger.error(
        `Cancelling payments for user=${event.userId} failed.`,
        error,
      );
    }
  }
}