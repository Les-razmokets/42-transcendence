import { describe, it, expect } from 'vitest';
import {
  TABLE_VIDE,
  BLINDE_MAX,
  enCentimes,
  enFrancs,
  placesMax,
  validerTable,
  versConfigTable,
  versChamps,
  type ChampsTable,
} from './formulaire';
import type { Table } from '@transcendence/shared';


const valide: ChampsTable = {
  nom: 'Table 1',
  variante: 'TEXAS_HOLDEM',
  petiteBlinde: '1',
  grosseBlinde: '2',
  places: '9',
};

describe('enFrancs', () => {
  it('accepte un nombre entier de francs, espaces autour compris', () => {
    expect(enFrancs('5')).toBe(5);
    expect(enFrancs(' 10 ')).toBe(10);
  });

  it('refuse les decimales et ce qui n est pas un nombre entier', () => {
    expect(enFrancs('')).toBeNull();
    expect(enFrancs('abc')).toBeNull();
    expect(enFrancs('-1')).toBeNull();
    expect(enFrancs('0.5')).toBeNull();
    expect(enFrancs('1,5')).toBeNull();
  });
});

describe('enCentimes', () => {
  it('convertit des francs en centimes', () => {
    expect(enCentimes('2')).toBe(200);
    expect(enCentimes('1.5')).toBe(150);
    expect(enCentimes('0.05')).toBe(5);
  });

  it('accepte la virgule et les espaces autour', () => {
    expect(enCentimes(' 1,50 ')).toBe(150);
  });

  it('refuse ce qui n est pas un montant', () => {
    expect(enCentimes('')).toBeNull();
    expect(enCentimes('abc')).toBeNull();
    expect(enCentimes('-1')).toBeNull();
    expect(enCentimes('1.555')).toBeNull();
  });
});

describe('placesMax', () => {
  it('10 places en Hold’em, 8 en Omaha', () => {
    expect(placesMax('TEXAS_HOLDEM')).toBe(10);
    expect(placesMax('OMAHA')).toBe(8);
  });
});

describe('validerTable', () => {
  it("ne renvoie aucune erreur pour une table valide", () => {
    expect(validerTable(valide)).toEqual({});
  });

  it('exige un nom', () => {
    expect(validerTable({ ...valide, nom: '   ' }).nom).toBe('admin.ecranTables.erreurNom');
  });

  // Fiche d'évaluation : validation front ET back. Un nom de table fait au plus
  // 50 caractères (même règle que le nom du casino), espaces autour non comptés.
  describe('longueur du nom : 50 caractères au plus', () => {
    it('50 caractères : accepté', () => {
      expect(validerTable({ ...valide, nom: 'x'.repeat(50) }).nom).toBeUndefined();
    });

    it('51 caractères : refusé, avec le message « trop long »', () => {
      expect(validerTable({ ...valide, nom: 'x'.repeat(51) }).nom).toBe(
        'admin.ecranTables.erreurNomTropLong',
      );
    });

    it('les espaces autour ne comptent pas : 50 caractères entourés d’espaces passent', () => {
      expect(validerTable({ ...valide, nom: `  ${'x'.repeat(50)}  ` }).nom).toBeUndefined();
    });

    it('les espaces au milieu comptent', () => {
      expect(validerTable({ ...valide, nom: `${'x'.repeat(25)} ${'x'.repeat(25)}` }).nom).toBe(
        'admin.ecranTables.erreurNomTropLong',
      );
    });

    it('les caractères accentués comptent pour un', () => {
      expect(validerTable({ ...valide, nom: 'é'.repeat(50) }).nom).toBeUndefined();
      expect(validerTable({ ...valide, nom: 'é'.repeat(51) }).nom).toBe(
        'admin.ecranTables.erreurNomTropLong',
      );
    });

    it('un nom trop long ne cache pas les autres erreurs', () => {
      const e = validerTable({ ...valide, nom: 'x'.repeat(51), petiteBlinde: '' });
      expect(e.nom).toBe('admin.ecranTables.erreurNomTropLong');
      expect(e.petiteBlinde).toBe('admin.ecranTables.erreurBlinde');
    });

    it('le nom envoyé au backend est celui sans les espaces autour (donc ≤ 50)', () => {
      const config = versConfigTable({ ...valide, nom: `  ${'x'.repeat(50)}  ` });
      expect(config.name).toBe('x'.repeat(50));
    });
  });

  it('refuse des blinds vides ou nulles', () => {
    const e = validerTable({ ...valide, petiteBlinde: '', grosseBlinde: '0' });
    expect(e.petiteBlinde).toBe('admin.ecranTables.erreurBlinde');
    expect(e.grosseBlinde).toBe('admin.ecranTables.erreurBlinde');
  });

  it('refuse des blinds avec decimales', () => {
    const e = validerTable({ ...valide, petiteBlinde: '0.5', grosseBlinde: '1,5' });
    expect(e.petiteBlinde).toBe('admin.ecranTables.erreurBlinde');
    expect(e.grosseBlinde).toBe('admin.ecranTables.erreurBlinde');
  });

  it('refuse une grosse blinde plus petite que la petite', () => {
    const e = validerTable({ ...valide, petiteBlinde: '5', grosseBlinde: '2' });
    expect(e.grosseBlinde).toBe('admin.ecranTables.erreurGrosseBlinde');
  });

  it('limite les places de 2 a 10, et a 8 en Omaha', () => {
    expect(validerTable({ ...valide, places: '1' }).places).toBe('admin.ecranTables.erreurPlaces');
    expect(validerTable({ ...valide, places: '11' }).places).toBe('admin.ecranTables.erreurPlaces');
    expect(validerTable({ ...valide, places: '4.5' }).places).toBe('admin.ecranTables.erreurPlaces');
    expect(validerTable({ ...valide, variante: 'OMAHA', places: '9' }).places)
      .toBe('admin.ecranTables.erreurPlaces');
    expect(validerTable({ ...valide, variante: 'OMAHA', places: '8' })).toEqual({});
  });
});

describe('versConfigTable', () => {
  it('prepare le corps de la requete, blinds en francs', () => {
    expect(versConfigTable({ ...valide, nom: ' Table 1 ', petiteBlinde: ' 1 ' })).toEqual({
      name: 'Table 1',
      variant: 'TEXAS_HOLDEM',
      smallBlind: 1,
      bigBlind: 2,
      maxSeats: 9,
    });
  });
});

describe('versChamps', () => {
	const table: Table = {
	  id: 't1',
	  casinoId: 'c1',
	  name: 'Omaha High',
	  variant: 'OMAHA',
	  smallBlind: 5,
	  bigBlind: 10,
	  maxSeats: 8,
	  status: 'OPEN',
	  moneyOnTable: 0,
	  seats: [],
	};

	it('convertit une table en valeurs de formulaire, blinds en francs', () => {
	  expect(versChamps(table)).toEqual({
		nom: 'Omaha High',
		variante: 'OMAHA',
		petiteBlinde: '5',
		grosseBlinde: '10',
		places: '8',
	  });
	});

	it('aller-retour: le formulaire pre-rempli est valide et redonne la meme configuration', () => {
	  const champs = versChamps(table);
	  expect(validerTable(champs)).toEqual({});
	  expect(versConfigTable(champs)).toEqual({
		name: 'Omaha High',
		variant: 'OMAHA',
		smallBlind: 5,
		bigBlind: 10,
		maxSeats: 8,
	  });
	});
	it('refuse une blinde au-dessus du maximum', () => {
		const e = validerTable({ ...TABLE_VIDE, nom: 'T', petiteBlinde: '1', grosseBlinde: String(BLINDE_MAX + 1) });
		expect(e.grosseBlinde).toBe('admin.ecranTables.erreurBlindeTropGrande');
	  });

	  it("refuse un montant d'argent qui ne tient pas en base", () => {
		expect(enCentimes('99999999999')).toBeNull();
		expect(enCentimes('1000000')).toBe(100000000);   // 1 million de francs : accepte
	  });
  });
