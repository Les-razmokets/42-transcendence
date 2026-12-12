import { z } from 'zod';
import { isoDate } from './dates.js';
import { ReservationStatus } from './enums.js';
import { paymentSchema } from './payments.js';

// response schema for a reservation
// not exposed:
// - seat / user / notifications: relations, not loaded without `include`
//   (seatId / userId are enough for the front for now)
// - payment: not embedded, exposed by the /payments routes (see payments.ts)
// notes:
// - userId: only the player sees their own reservation for now; a public
//   schema without userId will be needed if reservations are shown to others
// - updatedAt: changes on every write to the row, including automatic ones
//   (expiration, payment confirmation), not only player edits
export const reservationSchema = z.object({
  id: z.string(),
  userId: z.string(),
  seatId: z.string(),
  createdAt: isoDate,
  arrivalAt: isoDate,
  updatedAt: isoDate,
  seatedAt: isoDate.nullable(),
  leftAt: isoDate.nullable(),
  cancelledAt: isoDate.nullable(),
  status: z.enum(ReservationStatus),
});
export type Reservation = z.infer<typeof reservationSchema>;
export type ReservationInput = z.input<typeof reservationSchema>;

export const floorReservationSchema = reservationSchema.extend({
  user: z.object({ pseudo: z.string() }),
  seat: z.object({ seatNumber: z.int(),  table: z.object({ id: z.string(), name: z.string() }) }),
});
export type FloorReservation = z.infer<typeof floorReservationSchema>;
export type FloorReservationInput = z.input<typeof floorReservationSchema>;

export const reservationWithPaymentSchema = reservationSchema.extend({
  payment: paymentSchema.nullable(),
});
export type ReservationWithPayments = z.infer<typeof reservationWithPaymentSchema>;
export type ReservationWithPaymentsInput = z.input<typeof reservationWithPaymentSchema>;
