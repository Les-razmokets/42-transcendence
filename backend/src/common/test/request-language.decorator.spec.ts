import { describe, it, expect } from '@jest/globals';
import type { ExecutionContext } from '@nestjs/common';
import { requestLanguageFactory } from '../request-language.decorator';

/*
 * Écrit à partir du ticket « emails dans la langue de l'utilisateur », pas du code.
 * Le front envoie `Accept-Language: <langue du site>` à chaque appel.
 * Le décorateur ramène cet en-tête à une langue supportée : fr, en ou de.
 *  - la première langue SUPPORTÉE, dans l'ordre de l'en-tête ;
 *  - insensible à la casse, la région est ignorée (de-CH -> de) ;
 *  - les q-values sont ignorées : le front n'envoie qu'une langue ;
 *  - sinon : en. Il ne lève JAMAIS d'erreur : un en-tête bizarre est le
 *    problème du client, et ne doit pas faire échouer un export ou une suppression.
 */

// Un faux contexte HTTP : seule la requête et ses en-têtes comptent.
const ctxWith = (headers: Record<string, string | undefined>) =>
  ({
    switchToHttp: () => ({
      getRequest: () => ({ headers }),
    }),
  }) as unknown as ExecutionContext;

const languageOf = (header?: string) =>
  requestLanguageFactory(
    undefined,
    ctxWith(header === undefined ? {} : { 'accept-language': header }),
  );

describe('RequestLanguage', () => {
  describe('une langue supportée est reconnue', () => {
    it.each([
      ['fr', 'fr'],
      ['en', 'en'],
      ['de', 'de'],
    ])('%s -> %s', (header, expected) => {
      expect(languageOf(header)).toBe(expected);
    });
  });

  describe('la forme de l’en-tête ne change rien', () => {
    it.each([
      ['DE', 'de'],
      ['Fr', 'fr'],
      ['de-CH', 'de'],
      ['fr-CH', 'fr'],
      ['en-GB', 'en'],
      ['  de  ', 'de'],
      ['de;q=0.5', 'de'],
    ])('%j -> %s', (header, expected) => {
      expect(languageOf(header)).toBe(expected);
    });
  });

  describe('un en-tête complet de navigateur', () => {
    it('prend la première langue de la liste', () => {
      expect(languageOf('de-CH,de;q=0.9,en;q=0.8')).toBe('de');
    });

    it('saute les langues non supportées pour prendre la première supportée', () => {
      expect(languageOf('it-CH,it;q=0.9,fr;q=0.8,en;q=0.7')).toBe('fr');
    });
  });

  describe('sinon : anglais, sans erreur', () => {
    it.each([
      ['en-tête absent', undefined],
      ['en-tête vide', ''],
      ['langue non supportée', 'it'],
      ['joker', '*'],
      ['n’importe quoi', ';;,,q=abc'],
      ['ressemble à une langue sans en être une', 'french'],
    ])('%s -> en', (_label, header) => {
      expect(() => languageOf(header)).not.toThrow();
      expect(languageOf(header)).toBe('en');
    });
  });
});
