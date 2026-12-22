import {
  BadRequestException,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import Stripe from 'stripe';
import { Public } from '../auth/utils/public.decorator';
import { StripeService } from './stripe.service';
import { PaymentsService } from './payments.service';
import { SkipThrottle } from '@nestjs/throttler';

// Called by Stripe (or stripe-cli in dev), never by the front.
// No cookie: authenticity comes from the Stripe-Signature header,
// checked against the raw body (rawBody: true in main.ts).
@Public()
@SkipThrottle()
@Controller('payments/webhook')
export class PaymentsWebhookController {
  constructor(
    private readonly stripeService: StripeService,
    private readonly paymentsService: PaymentsService,
  ) {}

  // Vérifie la signature Stripe sur le corps brut, puis transmet l'événement au
  // service. Signature absente ou invalide : 400.
  @Post()
  @HttpCode(HttpStatus.OK)
  async handle(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string | undefined,
  ): Promise<void> {
    if (!signature || !req.rawBody)
      throw new BadRequestException('Missing Stripe signature');
    let event: Stripe.Event;
    try {
      event = this.stripeService.client.webhooks.constructEvent(
        req.rawBody,
        signature,
        this.stripeService.webhookSecret,
      );
    } catch {
      throw new BadRequestException('Invalid Stripe signature');
    }
    await this.paymentsService.handleWebhookEvent(event);
  }
}
