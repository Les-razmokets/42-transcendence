import type { Language } from '@transcendence/shared';
import type { EmailContent } from './mail.struct';

// Confirmation emails for GDPR data operations.
// Rule: an email confirms an action, it never carries the data itself
// (no export content, no old or new field values). Email is not a safe channel.

interface LanguagePack {
  locale: string;
  fields: Record<string, string>;
  exported: (date: string) => EmailContent;
  updated: (date: string, fields: string) => EmailContent;
  deleted: (date: string) => EmailContent;
}

const PACKS: Record<Language, LanguagePack> = {
  fr: {
    locale: 'fr-CH',
    fields: {
      firstName: 'prénom',
      lastName: 'nom de famille',
      pseudo: 'pseudo',
      phone: 'numéro de téléphone',
      role: 'rôle',
    },
    exported: (date) => ({
      subject: 'Tes données ont été exportées',
      text:
        'Bonjour,\n\n' +
        `Tes données personnelles ont été exportées depuis ton compte le ${date}.\n\n` +
        "Si ce n'était pas toi, change ton mot de passe ou contacte le support.",
    }),
    updated: (date, fields) => ({
      subject: 'Ton profil a été mis à jour',
      text:
        'Bonjour,\n\n' +
        `Ton profil a été mis à jour le ${date}.\n` +
        `Modifications : ${fields}.\n\n` +
        "Si ce n'était pas toi, change ton mot de passe ou contacte le support.",
    }),
    deleted: (date) => ({
      subject: 'Ton compte a été supprimé',
      text:
        'Bonjour,\n\n' +
        `Ton compte a été supprimé le ${date}.\n` +
        'Tes données personnelles ont été anonymisées et tes futures réservations ont été annulées et remboursées.\n\n' +
        "Si ce n'était pas toi, contacte le support.",
    }),
  },
  en: {
    locale: 'en-GB',
    fields: {
      firstName: 'first name',
      lastName: 'last name',
      pseudo: 'pseudo',
      phone: 'phone number',
      role: 'role',
    },
    exported: (date) => ({
      subject: 'Your data was exported',
      text:
        'Hello,\n\n' +
        `Your personal data was exported from your account on ${date}.\n\n` +
        'If you did not do this, change your password or contact support.',
    }),
    updated: (date, fields) => ({
      subject: 'Your profile was updated',
      text:
        'Hello,\n\n' +
        `Your profile was updated on ${date}.\n` +
        `Changed: ${fields}.\n\n` +
        'If you did not do this, change your password or contact support.',
    }),
    deleted: (date) => ({
      subject: 'Your account was deleted',
      text:
        'Hello,\n\n' +
        `Your account was deleted on ${date}.\n` +
        'Your personal data was anonymized and your future reservations were cancelled and refunded.\n\n' +
        'If you did not do this, contact support.',
    }),
  },
  de: {
    locale: 'de-CH',
    fields: {
      firstName: 'Vorname',
      lastName: 'Nachname',
      pseudo: 'Pseudonym',
      phone: 'Telefonnummer',
      role: 'Rolle',
    },
    exported: (date) => ({
      subject: 'Deine Daten wurden exportiert',
      text:
        'Hallo,\n\n' +
        `Deine persönlichen Daten wurden am ${date} aus deinem Konto exportiert.\n\n` +
        'Falls du das nicht warst, ändere dein Passwort oder wende dich an den Support.',
    }),
    updated: (date, fields) => ({
      subject: 'Dein Profil wurde aktualisiert',
      text:
        'Hallo,\n\n' +
        `Dein Profil wurde am ${date} aktualisiert.\n` +
        `Geändert: ${fields}.\n\n` +
        'Falls du das nicht warst, ändere dein Passwort oder wende dich an den Support.',
    }),
    deleted: (date) => ({
      subject: 'Dein Konto wurde gelöscht',
      text:
        'Hallo,\n\n' +
        `Dein Konto wurde am ${date} gelöscht.\n` +
        'Deine persönlichen Daten wurden anonymisiert und deine künftigen Reservierungen wurden storniert und erstattet.\n\n' +
        'Falls du das nicht warst, wende dich an den Support.',
    }),
  },
};

// The container runs in UTC: format in the casinos' time zone, readable.
const formatDate = (at: Date, locale: string) =>
  at.toLocaleString(locale, { timeZone: 'Europe/Zurich' });

// Field keys -> readable labels in the pack's language, joined for the text.
// fields = names of the changed fields, never their values.
const fieldLabels = (fields: string[], pack: LanguagePack) =>
  fields.map((f) => pack.fields[f] ?? f).join(', ');

export const exportedEmail = (at: Date, lang: Language): EmailContent => {
  const pack = PACKS[lang];
  return pack.exported(formatDate(at, pack.locale));
};

// fields = keys of the PATCH body.
export const updatedEmail = (
  fields: string[],
  at: Date,
  lang: Language,
): EmailContent => {
  const pack = PACKS[lang];
  const labels = fieldLabels(fields, pack);
  return pack.updated(formatDate(at, pack.locale), labels);
};

export const deletedEmail = (at: Date, lang: Language): EmailContent => {
  const pack = PACKS[lang];
  return pack.deleted(formatDate(at, pack.locale));
};

export const adminUpdatedEmail = (fields: string[], at: Date): EmailContent => {
  const pack = PACKS.en;
  const labels = fieldLabels(fields, pack);
  return {
    subject: 'Your profile was updated by an administrator',
    text:
      'Hello,\n\n' +
      `Your profile was updated on ${formatDate(at, pack.locale)} by an administrator.\n` +
      `Changed: ${labels}.\n\n` +
      'If anything is not right, please contact support.',
  };
};
