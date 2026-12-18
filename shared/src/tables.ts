import { z } from 'zod';
import { PokerVariant, SeatStatus, TableStatus } from './enums.js';

// response schema for a seat inside a table
export const seatSchema = z.object({
  id: z.string(),
  seatNumber: z.number(),
  status: z.enum(SeatStatus),
  // true if the seat has a PENDING_PAYMENT or CONFIRMED reservation
  // on the current casino day; who reserved it is not exposed
  reserved: z.boolean(),
});

// response schema for a poker table
// dates are not exposed:
// - createdAt / updatedAt / moneyUpdatedAt: not needed by the front for now
// - deletedAt: deleted tables and seats are never returned, so always null
export const tableSchema = z.object({
  id: z.string(),
  casinoId: z.string(),
  name: z.string(),
  smallBlind: z.number(),
  bigBlind: z.number(),
  maxSeats: z.number(),
  status: z.enum(TableStatus),
  moneyOnTable: z.number(),
  seats: z.array(seatSchema),
  variant: z.enum(PokerVariant),
});
export type Table = z.infer<typeof tableSchema>;
