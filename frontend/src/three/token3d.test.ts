import { describe, expect, it } from 'vitest';
import { indexDepuisNom, nomPlace } from './modele';

describe('nomPlace', () => {
  it('place 1 = Seat_09 (en bas à gauche), place 9 = Seat_01 (en bas à droite)', () => {
    expect(nomPlace(0)).toBe('Seat_09');
    expect(nomPlace(8)).toBe('Seat_01');
  });
});

describe('indexDepuisNom', () => {
  it('fait l’inverse de nomPlace', () => {
    for (let i = 0; i < 9; i++)
      expect(indexDepuisNom(nomPlace(i))).toBe(i);
  });

  it('ignore les autres objets du modèle', () => {
    expect(indexDepuisNom('Seat_01_POV')).toBeNull();
    expect(indexDepuisNom('Table')).toBeNull();
  });
});
