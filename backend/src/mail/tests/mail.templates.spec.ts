import { describe, it, expect } from '@jest/globals';
import {
  deletedEmail,
  exportedEmail,
  updatedEmail,
} from '../utils/mail.templates';

/*
 * Écrit à partir du ticket « emails de confirmation RGPD », pas du code.
 * Un email par opération (export, modification, suppression) :
 *  - il CONFIRME l'action, il ne transporte jamais les données
 *    (aucune valeur de champ, aucun contenu d'export) ;
 *  - la modification nomme les champs changés, jamais leurs valeurs ;
 *  - il dit quand l'action a eu lieu, et quoi faire si ce n'était pas vous.
 */

// 14 décembre 2026, 09:30 UTC = 10:30 à Zurich (heure d'hiver)
const AT = new Date('2026-12-14T09:30:00.000Z');

const all = [
  ['export', exportedEmail(AT, 'en')],
  ['modification', updatedEmail(['firstName'], AT, 'en')],
  ['suppression', deletedEmail(AT, 'en')],
] as const;

describe('templates des emails de confirmation', () => {
  it.each(all)('%s : un sujet et un texte non vides', (_kind, email) => {
    expect(email.subject.trim().length).toBeGreaterThan(0);
    expect(email.text.trim().length).toBeGreaterThan(0);
  });

  it('les trois sujets sont différents (on reconnaît l’opération dans la boîte)', () => {
    const subjects = all.map(([, e]) => e.subject);
    expect(new Set(subjects).size).toBe(3);
  });

  it.each(all)(
    '%s : donne la date de l’action, en heure de Zurich',
    (_kind, email) => {
      expect(email.text).toContain('14');
      expect(email.text).toContain('2026');
      expect(email.text).toContain('10:30');
    },
  );

  it.each(all)(
    "%s : dit quoi faire si ce n'était pas l'utilisateur",
    (_kind, email) => {
      expect(email.text.toLowerCase()).toMatch(/support/);
    },
  );

  it.each(all)(
    "%s : pas d'indentation parasite en début de ligne",
    (_kind, email) => {
      for (const line of email.text.split('\n'))
        expect(line).not.toMatch(/^\s+\S/);
    },
  );

  it.each(all)(
    '%s : pas de date brute en anglais (format Date par défaut)',
    (_kind, email) => {
      expect(email.text).not.toMatch(/GMT|Coordinated Universal Time/);
    },
  );

  describe('modification', () => {
    it('nomme chaque champ modifié, lisiblement', () => {
      const { text } = updatedEmail(['firstName', 'phone'], AT, 'en');
      expect(text.toLowerCase()).toContain('first name');
      expect(text.toLowerCase()).toContain('phone');
    });

    it('ne nomme pas les champs non modifiés', () => {
      const { text } = updatedEmail(['pseudo'], AT, 'en');
      expect(text.toLowerCase()).not.toContain('first name');
      expect(text.toLowerCase()).not.toContain('last name');
      expect(text.toLowerCase()).not.toContain('phone');
    });

    it("n'affiche pas les clés techniques camelCase", () => {
      const { text } = updatedEmail(['firstName', 'lastName'], AT, 'en');
      expect(text).not.toContain('firstName');
      expect(text).not.toContain('lastName');
    });
  });

  describe('suppression', () => {
    it('dit que le compte a été supprimé', () => {
      expect(deletedEmail(AT, 'en').text.toLowerCase()).toContain('deleted');
    });
  });
});
