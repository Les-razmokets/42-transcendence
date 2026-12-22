import { z } from "zod";
import { isoDate } from "./dates.js";
import { PaymentStatus, ReservationStatus } from "./enums.js";

export const PAYMENT_CURRENCY = "chf" as const;
// Buy-in rule (casino standard): 50 to 150 big blinds, in steps of 5 big blinds.
// Shared so the front slider and the backend check can never disagree.
export const BUY_IN_MIN_BB = 50;
export const BUY_IN_MAX_BB = 150;
export const BUY_IN_STEP_BB = 5;
// max blind (CHF): 150 big blinds x 6000 = 900 000, under Stripe's
// 999 999.99 per-payment limit. Checked by the front form and the back DTO.
export const MAX_BLIND = 6000;

// Calcule le buy-in minimum, maximum et le pas à partir de la big blind, dans
// la même unité qu'elle.
export function buyInLimits(bigBlind: number) {
  return {
    min: BUY_IN_MIN_BB * bigBlind,
    max: BUY_IN_MAX_BB * bigBlind,
    step: BUY_IN_STEP_BB * bigBlind,
  };
}

// Vérifie qu'un montant est entier, dans les limites et sur un pas valide. Le
// montant et la big blind doivent être dans la même unité.
export function isValidBuyIn(amount: number, bigBlind: number): boolean {
  const { min, max, step } = buyInLimits(bigBlind);
  return Number.isInteger(amount) && amount >= min && amount <= max && amount % step === 0;
}

export const paymentSchema = z.object({
  id: z.string(),
  reservationId: z.string(),
  amount: z.int(),
  status: z.enum(PaymentStatus),
  createdAt: isoDate,
  paidAt: isoDate.nullable(),
  refundedAt: isoDate.nullable(),
});
export type Payment = z.infer<typeof paymentSchema>;
export type PaymentInput = z.input<typeof paymentSchema>;

export const createPaymentResponseSchema = z.object({
  clientSecret: z.string(),
  amount: z.int(),
  expiresAt: isoDate,
  currency: z.literal(PAYMENT_CURRENCY),
});
export type CreatePaymentResponse = z.infer<typeof createPaymentResponseSchema>;
export type CreatePaymentResponseInput = z.input<
  typeof createPaymentResponseSchema
>;

export const myPaymentSchema = paymentSchema.extend({
  reservation: z.object({
    id: z.string(),
    arrivalAt: isoDate,
    status: z.enum(ReservationStatus),
    seat: z.object({
      seatNumber: z.int(),
      table: z.object({
        id: z.string(),
        name: z.string(),
        casino: z.object({ id: z.string(), name: z.string() }),
      }),
    }),
  }),
});
export type MyPayment = z.infer<typeof myPaymentSchema>;
export type MyPaymentInput = z.input<typeof myPaymentSchema>;

export const casinoPaymentSchema = paymentSchema.extend({
  reservation: z.object({
    id: z.string(),
    arrivalAt: isoDate,
    status: z.enum(ReservationStatus),
    user: z.object({ pseudo: z.string() }),
    seat: z.object({
      seatNumber: z.int(),
      table: z.object({ id: z.string(), name: z.string() }),
    }),
  }),
});
export type CasinoPayment = z.infer<typeof casinoPaymentSchema>;
export type CasinoPaymentInput = z.input<typeof casinoPaymentSchema>;

export const casinoPaymentsSchema = z.object({
  items: z.array(casinoPaymentSchema),
  totals: z.object({ collected: z.int(), refunded: z.int() }),
});
export type CasinoPayments = z.infer<typeof casinoPaymentsSchema>;
export type CasinoPaymentsInput = z.input<typeof casinoPaymentsSchema>;
