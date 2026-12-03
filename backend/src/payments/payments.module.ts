import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { stripeConfig } from './stripe.config';
import { StripeService } from './stripe.service';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';

@Module({
  imports: [ConfigModule.forFeature(stripeConfig)],
  providers: [StripeService, PaymentsService],
  exports: [StripeService],
  controllers: [PaymentsController],
})
export class PaymentsModule {}
