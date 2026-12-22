import { describe, expect, it } from 'vitest';
import { telephoneValide } from './telephone';

describe('telephoneValide', () => {
  describe('numéros acceptés', () => {
    it.each([
      ['format suisse local', '079 123 45 67'],
      ['format international avec +', '+41 79 123 45 67'],
      ['sans espaces', '0791234567'],
      ['international sans espaces', '+41791234567'],
      ['espaces multiples entre les groupes', '079  123   45 67'],
    ])('%s : « %s »', (_, numero) => {
      expect(telephoneValide(numero)).toBe(true);
    });
  });

  describe('caractères interdits', () => {
    it.each([
      ['lettres seules', 'abc'],
      ['lettres mélangées aux chiffres', '079 123 45 6a'],
      ['tirets', '+41-79-123-45-67'],
      ['points', '079.123.45.67'],
      ['parenthèses', '(079) 123 45 67'],
      ['+ au milieu', '41+79 123 45 67'],
      ['+ à la fin', '079 123 45 67+'],
      ['deux +', '++41 79 123 45 67'],
    ])('%s : « %s » est refusé', (_, numero) => {
      expect(telephoneValide(numero)).toBe(false);
    });
  });

  describe('nombre de chiffres : entre 9 et 15', () => {
    it('accepte exactement 9 chiffres', () => {
      expect(telephoneValide('123456789')).toBe(true);
    });

    it('accepte exactement 15 chiffres', () => {
      expect(telephoneValide('123456789012345')).toBe(true);
    });

    it('refuse 8 chiffres', () => {
      expect(telephoneValide('12345678')).toBe(false);
    });

    it('refuse 16 chiffres', () => {
      expect(telephoneValide('1234567890123456')).toBe(false);
    });

    it('ne compte pas les espaces comme des chiffres', () => {
      // 8 chiffres + espaces : plus de 9 caractères, mais trop peu de chiffres
      expect(telephoneValide('12 34 56 78')).toBe(false);
    });

    it('ne compte pas le + comme un chiffre', () => {
      expect(telephoneValide('+12345678')).toBe(false);
      expect(telephoneValide('+123456789012345')).toBe(true);
      expect(telephoneValide('+1234567890123456')).toBe(false);
    });
  });

  describe('saisies vides', () => {
    it.each([
      ['chaîne vide', ''],
      ['+ seul', '+'],
      ['espaces seuls', '     '],
    ])('%s est refusé', (_, numero) => {
      expect(telephoneValide(numero)).toBe(false);
    });
  });
});
