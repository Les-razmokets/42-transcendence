import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { stripeConfig } from './stripe.config';
import { StripeService } from './stripe.service';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PaymentsWebhookController } from './payments-webhook.controller';
import { PaymentsScheduler } from './utils/payments.scheduler';

@Module({
  imports: [ConfigModule.forFeature(stripeConfig)],
  providers: [StripeService, PaymentsService, PaymentsScheduler],
  exports: [StripeService, PaymentsService],
  controllers: [PaymentsController, PaymentsWebhookController],
})
export class PaymentsModule {}
