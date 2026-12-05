import { registerAs } from '@nestjs/config';

// Stripe settings, read from .env and injected with @Inject(stripeConfig.KEY).
// Throws at boot if a variable is missing or invalid.
// Test keys only (sk_test_): a live key is refused on purpose.
export const stripeConfig = registerAs('stripe', () => {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (
    !secretKey?.startsWith('sk_test_') ||
    !webhookSecret?.startsWith('whsec_')
  )
    throw new Error('Missing or invalid STRIPE_* variables.');

  return { secretKey, webhookSecret };
});
