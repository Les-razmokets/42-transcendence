import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { stripeConfig } from './stripe.config';
import { StripeService } from './stripe.service';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PaymentsWebhookController } from './payments-webhook.controller';
import { PaymentsScheduler } from './utils/payments.scheduler';
import { PaymentsListener } from './payments.listener';
import { CasinosModule } from '../casinos/casinos.module';
import { CasinoPaymentsController } from './casino-payments.controller';

@Module({
  imports: [ConfigModule.forFeature(stripeConfig), CasinosModule],
  providers: [
    StripeService,
    PaymentsService,
    PaymentsScheduler,
    PaymentsListener,
  ],
  exports: [StripeService, PaymentsService],
  controllers: [
    PaymentsController,
    PaymentsWebhookController,
    CasinoPaymentsController,
  ],
})
export class PaymentsModule {}
