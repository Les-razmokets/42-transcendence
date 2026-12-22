import type { PokerVariant, Table } from "@transcendence/shared";
import type { ConfigTable } from "./api";
import { LONGUEUR_MAX } from "../settings/formulaire";

export type ChampsTable = {
	nom: string;
	variante: PokerVariant;
	petiteBlinde: string;
	grosseBlinde: string;
	places: string;
};

export type ErreursTable = Partial<Record<keyof ChampsTable, string>>;

export const PLACES_MIN = 2;

const CENTIMES_MAX = 2_147_483_647;
//pour rester en dessous de la limite max par paiement de stripe (999'999,99)
export const BLINDE_MAX = 6000;

export function placesMax(variante: PokerVariant): number {
	return variante === 'OMAHA' ? 8 : 10;
}

export function enFrancs(texte: string): number | null {
	const propre = texte.trim();
	if (propre === '')
		return null;
	const francs = Number(propre);
	if (!Number.isInteger(francs) || francs < 0)
		return null;
	return francs;
}

export function enCentimes(texte: string): number | null {
	const propre = texte.trim().replace(',', '.');
	if (propre === '')
		return null;
	const francs = Number(propre);
	if (!Number.isFinite(francs) || francs < 0)
		return null;
	const centimes = Math.round(francs * 100);
	if (Math.abs(francs * 100 - centimes) > 0.000001 || centimes > CENTIMES_MAX)
		return null;
	return centimes;
}

export function validerTable(champs: ChampsTable): ErreursTable {
	const e: ErreursTable = {};

	if (!champs.nom.trim())
		e.nom = 'admin.ecranTables.erreurNom';
	else if (champs.nom.trim().length > LONGUEUR_MAX)
		e.nom = 'admin.ecranTables.erreurNomTropLong';

	const petite = enFrancs(champs.petiteBlinde);
	const grosse = enFrancs(champs.grosseBlinde);
	if (petite === null || petite < 1)
		e.petiteBlinde = 'admin.ecranTables.erreurBlinde';
	else if (petite > BLINDE_MAX)
		e.petiteBlinde = 'admin.ecranTables.erreurBlindeTropGrande';
	if (grosse === null || grosse < 1)
		e.grosseBlinde = 'admin.ecranTables.erreurBlinde';
	else if (grosse > BLINDE_MAX)
		e.grosseBlinde = 'admin.ecranTables.erreurBlindeTropGrande';
	else if (petite !== null && grosse < petite)
		e.grosseBlinde = 'admin.ecranTables.erreurGrosseBlinde';

	const places = Number(champs.places);
	if (!Number.isInteger(places) || places < PLACES_MIN || places > placesMax(champs.variante))
		e.places = 'admin.ecranTables.erreurPlaces';

	return e;
}

export function versConfigTable(champs: ChampsTable): ConfigTable {
	return {
		name: champs.nom.trim(),
		variant: champs.variante,
		smallBlind: enFrancs(champs.petiteBlinde) ?? 0,
		bigBlind: enFrancs(champs.grosseBlinde) ?? 0,
		maxSeats: Number(champs.places),
	};
}

export function versChamps(table: Table): ChampsTable {
	return {
		nom: table.name,
		variante: table.variant,
		petiteBlinde: String(table.smallBlind),
		grosseBlinde: String(table.bigBlind),
		places: String(table.maxSeats),
	};
}

export const TABLE_VIDE: ChampsTable = {
	nom: '',
	variante: 'TEXAS_HOLDEM',
	petiteBlinde: '',
	grosseBlinde: '',
	places: '9',
  };
