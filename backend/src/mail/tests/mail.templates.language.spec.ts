import { describe, it, expect } from '@jest/globals';
import {
  adminUpdatedEmail,
  deletedEmail,
  exportedEmail,
  updatedEmail,
} from '../utils/mail.templates';

/*
 * Écrit à partir du ticket « emails dans la langue de l'utilisateur », pas du code.
 *  - #15 : les emails que l'utilisateur déclenche lui-même (export, modification,
 *    suppression) existent en fr, en et de ;
 *  - #16 : la modification par un admin envoie un email EN ANGLAIS seulement
 *    (la langue de l'utilisateur n'est pas connue : la requête vient de l'admin).
 * Les règles des templates restent vraies dans chaque langue : pas de valeurs,
 * des noms de champs lisibles, la date en heure de Zurich.
 */

// 14 décembre 2026, 09:30 UTC = 10:30 à Zurich (heure d'hiver)
const AT = new Date('2026-12-14T09:30:00.000Z');
const LANGS = ['fr', 'en', 'de'] as const;

const builders = {
  export: (lang: (typeof LANGS)[number]) => exportedEmail(AT, lang),
  modification: (lang: (typeof LANGS)[number]) =>
    updatedEmail(['firstName', 'phone'], AT, lang),
  suppression: (lang: (typeof LANGS)[number]) => deletedEmail(AT, lang),
};
const KINDS = Object.keys(builders) as (keyof typeof builders)[];

describe('templates : une version par langue (#15)', () => {
  describe.each(KINDS)('%s', (kind) => {
    const build = builders[kind];

    it('les trois langues donnent trois sujets différents', () => {
      const subjects = LANGS.map((l) => build(l).subject);
      expect(new Set(subjects).size).toBe(3);
    });

    it('les trois langues donnent trois textes différents', () => {
      const texts = LANGS.map((l) => build(l).text);
      expect(new Set(texts).size).toBe(3);
    });

    it.each(LANGS)('%s : un sujet et un texte non vides', (lang) => {
      const email = build(lang);
      expect(email.subject.trim().length).toBeGreaterThan(0);
      expect(email.text.trim().length).toBeGreaterThan(0);
    });

    it.each(LANGS)('%s : la date de l’action, en heure de Zurich', (lang) => {
      const { text } = build(lang);
      expect(text).toContain('14');
      expect(text).toContain('2026');
      expect(text).toContain('10:30');
      expect(text).not.toMatch(/GMT|Coordinated Universal Time/);
    });

    it.each(LANGS)('%s : pas d’indentation parasite en début de ligne', (lang) => {
      for (const line of build(lang).text.split('\n'))
        expect(line).not.toMatch(/^\s+\S/);
    });
  });

  it('le français et l’allemand ne sont pas un texte anglais avec un autre sujet', () => {
    // une phrase de la version anglaise ne doit pas se retrouver telle quelle ailleurs
    for (const kind of KINDS) {
      const en = builders[kind]('en').text.split('\n').filter((l) => l.length > 20);
      for (const lang of ['fr', 'de'] as const)
        for (const line of en) expect(builders[kind](lang).text).not.toContain(line);
    }
  });

  describe('modification : noms des champs traduits', () => {
    it.each(LANGS)('%s : pas de clé technique camelCase', (lang) => {
      const { text } = updatedEmail(['firstName', 'lastName'], AT, lang);
      expect(text).not.toContain('firstName');
      expect(text).not.toContain('lastName');
    });

    it.each(['fr', 'de'] as const)(
      '%s : les noms des champs ne sont pas ceux de la version anglaise',
      (lang) => {
        const { text } = updatedEmail(['firstName', 'lastName'], AT, lang);
        expect(text.toLowerCase()).not.toContain('first name');
        expect(text.toLowerCase()).not.toContain('last name');
      },
    );

    it.each(LANGS)('%s : un champ non modifié n’est pas nommé', (lang) => {
      const one = updatedEmail(['pseudo'], AT, lang).text;
      const two = updatedEmail(['pseudo', 'phone'], AT, lang).text;
      // ajouter « phone » change le texte : il n'était donc pas déjà nommé
      expect(two).not.toBe(one);
    });
  });
});

describe('template : modification par un admin (#16)', () => {
  it('un sujet et un texte non vides', () => {
    const email = adminUpdatedEmail(['firstName'], AT);
    expect(email.subject.trim().length).toBeGreaterThan(0);
    expect(email.text.trim().length).toBeGreaterThan(0);
  });

  it('dit que la modification vient d’un administrateur', () => {
    expect(adminUpdatedEmail(['firstName'], AT).text.toLowerCase()).toContain(
      'administrator',
    );
  });

  it('se distingue de l’email de modification par l’utilisateur lui-même', () => {
    expect(adminUpdatedEmail(['firstName'], AT).subject).not.toBe(
      updatedEmail(['firstName'], AT, 'en').subject,
    );
  });

  it('nomme les champs changés, lisiblement, rôle compris', () => {
    const text = adminUpdatedEmail(['firstName', 'role'], AT).text.toLowerCase();
    expect(text).toContain('first name');
    expect(text).toContain('role');
    expect(text).not.toContain('firstname');
  });

  it('ne nomme pas les champs non modifiés', () => {
    const text = adminUpdatedEmail(['phone'], AT).text.toLowerCase();
    expect(text).not.toContain('first name');
    expect(text).not.toContain('last name');
    expect(text).not.toContain('role');
  });

  it('la date de l’action, en heure de Zurich', () => {
    const { text } = adminUpdatedEmail(['phone'], AT);
    expect(text).toContain('2026');
    expect(text).toContain('10:30');
    expect(text).not.toMatch(/GMT|Coordinated Universal Time/);
  });

  it("dit quoi faire si l'utilisateur n'était pas au courant", () => {
    expect(adminUpdatedEmail(['phone'], AT).text.toLowerCase()).toMatch(/support/);
  });
});
