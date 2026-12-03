import { describe, it, expect } from 'vitest';
import { enCentimes, placesMax, validerTable, versConfigTable, versChamps, type ChampsTable } from './formulaire';
import type { Table } from '@transcendence/shared';


const valide: ChampsTable = {
  nom: 'Table 1',
  variante: 'TEXAS_HOLDEM',
  petiteBlinde: '1',
  grosseBlinde: '2',
  places: '9',
};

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

  it('refuse des blinds vides ou nulles', () => {
    const e = validerTable({ ...valide, petiteBlinde: '', grosseBlinde: '0' });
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
  it('prepare le corps de la requete, blinds en centimes', () => {
    expect(versConfigTable({ ...valide, nom: ' Table 1 ', petiteBlinde: '0,50' })).toEqual({
      name: 'Table 1',
      variant: 'TEXAS_HOLDEM',
      smallBlind: 50,
      bigBlind: 200,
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
	  smallBlind: 150,
	  bigBlind: 300,
	  maxSeats: 8,
	  status: 'OPEN',
	  moneyOnTable: 0,
	  seats: [],
	};

	it('convertit une table en valeurs de formulaire, blinds en francs', () => {
	  expect(versChamps(table)).toEqual({
		nom: 'Omaha High',
		variante: 'OMAHA',
		petiteBlinde: '1.5',
		grosseBlinde: '3',
		places: '8',
	  });
	});

	it('aller-retour: le formulaire pre-rempli est valide et redonne la meme configuration', () => {
	  const champs = versChamps(table);
	  expect(validerTable(champs)).toEqual({});
	  expect(versConfigTable(champs)).toEqual({
		name: 'Omaha High',
		variant: 'OMAHA',
		smallBlind: 150,
		bigBlind: 300,
		maxSeats: 8,
	  });
	});
  });
