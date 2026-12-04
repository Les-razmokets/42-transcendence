// Own file, imports nothing: payments.service and reservations.service both
// need it, and importing it from reservations.service made a cycle
// (reservations.service -> payments.service -> reservations.service).

// A PENDING_PAYMENT reservation must be paid within 15 minutes of its creation.
export const PAYMENT_DELAY_MS = 15 * 60 * 1000;
