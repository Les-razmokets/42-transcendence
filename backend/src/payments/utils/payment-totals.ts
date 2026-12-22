import type { Payment } from '../../generated/prisma/client';
import { PaymentStatus } from '../../generated/prisma/enums';

type PaymentAmount = Pick<Payment, 'amount' | 'status' | 'stripeRefundId'>;

// Additionne les montants encaissés et remboursés. Un remboursement déjà
// demandé à Stripe compte comme remboursé, même avant sa confirmation.
export function paymentTotals(payments: PaymentAmount[]) {
  let collected = 0;
  let refunded = 0;
  for (const payment of payments) {
    if (
      payment.status === PaymentStatus.SUCCEEDED ||
      payment.status === PaymentStatus.REFUNDED
    ) {
      collected += payment.amount;
    }
    if (
      payment.status === PaymentStatus.REFUNDED ||
      (payment.status === PaymentStatus.SUCCEEDED &&
        Boolean(payment.stripeRefundId))
    ) {
      refunded += payment.amount;
    }
  }
  return { collected, refunded };
}
