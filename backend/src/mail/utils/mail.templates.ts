import type { EmailContent } from './mail.struct';

// Confirmation emails for GDPR data operations.
// Rule: an email confirms an action, it never carries the data itself
// (no export content, no old or new field values). Email is not a safe channel.

// Readable names for the fields a user can change (PATCH /users/me).
const FIELD_LABELS: Record<string, string> = {
  firstName: 'first name',
  lastName: 'last name',
  pseudo: 'pseudo',
  phone: 'phone number',
};

// The container runs in UTC: format in the casinos' time zone, readable.
const formatDate = (at: Date) =>
  at.toLocaleString('fr-CH', { timeZone: 'Europe/Zurich' });

export const exportedEmail = (at: Date): EmailContent => ({
  subject: 'Your data was exported',
  text:
    'Hello,\n\n' +
    `Your personal data was exported from your account on ${formatDate(at)}.\n\n` +
    'If you did not do this, change your password or contact support.',
});

// fields = names of the changed fields (keys of the PATCH body), never their values.
export const updatedEmail = (fields: string[], at: Date): EmailContent => ({
  subject: 'Your profile was updated',
  text:
    'Hello,\n\n' +
    `Your profile was updated on ${formatDate(at)}.\n` +
    `Changed: ${fields.map((f) => FIELD_LABELS[f] ?? f).join(', ')}.\n\n` +
    'If you did not do this, change your password or contact support.',
});

export const deletedEmail = (at: Date): EmailContent => ({
  subject: 'Your account was deleted',
  text:
    'Hello,\n\n' +
    `Your account was deleted on ${formatDate(at)}.\n` +
    'Your personal data was anonymized and your future reservations were cancelled and refunded.\n\n' +
    'If you did not do this, contact support.',
});
