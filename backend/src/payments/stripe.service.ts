import { Inject, Injectable } from '@nestjs/common';
import { stripeConfig } from './stripe.config';
import type { ConfigType } from '@nestjs/config';
import Stripe from 'stripe';

@Injectable()
export class StripeService {
  readonly client: Stripe;

  constructor(
    @Inject(stripeConfig.KEY)
    private readonly config: ConfigType<typeof stripeConfig>,
  ) {
    this.client = new Stripe(this.config.secretKey);
  }

  // Secret qui sert à vérifier la signature des webhooks Stripe.
  get webhookSecret(): string {
    return this.config.webhookSecret;
  }
}
