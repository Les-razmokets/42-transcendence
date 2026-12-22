import { Injectable } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PaymentsService } from '../payments.service';

@Injectable()
export class PaymentsScheduler {
  private readonly logger = new Logger(PaymentsScheduler.name);
  constructor(private readonly paymentsService: PaymentsService) {}

  // Toutes les 5 minutes : rembourse les paiements dont la réservation n'est
  // plus valable.
  @Cron(CronExpression.EVERY_5_MINUTES)
  async handleOrphanRefunds() {
    try {
      const count = await this.paymentsService.refundOrphans();
      if (count > 0) this.logger.log(`${count} orphan payments processed`);
    } catch (error) {
      this.logger.error('Failed to refund orphan payments', error);
    }
  }

  // Toutes les 5 minutes : annule chez Stripe les intents restés ouverts sur
  // des réservations expirées.
  @Cron(CronExpression.EVERY_5_MINUTES)
  async handleExpiredIntents() {
    try {
      const count = await this.paymentsService.cancelExpiredIntents();
      if (count > 0)
        this.logger.log(`${count} expired payment intents cancelled`);
    } catch (error) {
      this.logger.error('Failed to cancel expired payment intents', error);
    }
  }
}
