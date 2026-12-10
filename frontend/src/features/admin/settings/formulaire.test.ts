import { describe, it, expect } from 'vitest';
import type { PublicCasino } from '@transcendence/shared';
import {
  LONGUEUR_MAX,
  validerCasino,
  versChampsCasino,
  versModifCasino,
  type ChampsCasino,
} from './formulaire';

const valide: ChampsCasino = { nom: 'Casino Lumière', ville: 'Lyon', adresse: '1 quai Saint-Antoine' };

describe('validerCasino', () => {
  it("ne renvoie aucune erreur pour un casino valide", () => {
    expect(validerCasino(valide)).toEqual({});
  });

  it('exige les trois champs, meme remplis d espaces', () => {
    expect(validerCasino({ nom: '', ville: '   ', adresse: '' })).toEqual({
      nom: 'admin.reglagesCasino.erreurObligatoire',
      ville: 'admin.reglagesCasino.erreurObligatoire',
      adresse: 'admin.reglagesCasino.erreurObligatoire',
    });
  });

  it('limite chaque champ a 50 caracteres, espaces autour non comptes', () => {
    const long = 'a'.repeat(LONGUEUR_MAX + 1);
    expect(validerCasino({ ...valide, nom: long }).nom).toBe('admin.reglagesCasino.erreurTropLong');
    expect(validerCasino({ ...valide, ville: ` ${'a'.repeat(LONGUEUR_MAX)} ` })).toEqual({});
  });
});

describe('conversions', () => {
  it('pre-remplit le formulaire depuis le casino', () => {
    const casino: PublicCasino = { id: 'c1', name: 'Casino Lumière', city: 'Lyon', address: '1 quai Saint-Antoine' };
    expect(versChampsCasino(casino)).toEqual(valide);
  });

  it('prepare le corps de la requete, sans espaces autour', () => {
    expect(versModifCasino({ nom: ' Casino Soleil ', ville: 'Lyon ', adresse: ' 2 rue X' })).toEqual({
      name: 'Casino Soleil',
      city: 'Lyon',
      address: '2 rue X',
    });
  });
});
