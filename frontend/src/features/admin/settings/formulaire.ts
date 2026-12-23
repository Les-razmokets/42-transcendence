import type { PublicCasino } from "@transcendence/shared";
import type { ModifCasino } from "./api";

export type ChampsCasino = {
	nom: string;
	ville: string;
	adresse: string;
};

export type ErreursCasino = Partial<Record<keyof ChampsCasino, string>>;

export const LONGUEUR_MAX = 50;

// verifie les 3 champs (obligatoires, LONGUEUR_MAX caracteres max) et renvoie les erreurs par champ
export function validerCasino(champs: ChampsCasino): ErreursCasino {
	const e: ErreursCasino = {};

	for (const cle of ['nom', 'ville', 'adresse'] as const) {
		const valeur = champs[cle].trim();
		if (!valeur)
			e[cle] = 'admin.reglagesCasino.erreurObligatoire';
		else if (valeur.length > LONGUEUR_MAX)
			e[cle] = 'admin.reglagesCasino.erreurTropLong';
	}
	return e;
}

// casino du back -> champs du formulaire
export function versChampsCasino(casino: PublicCasino): ChampsCasino {
	return {
		nom: casino.name,
		ville: casino.city,
		adresse: casino.address,
	};
}

// champs du formulaire -> donnees pour le back (sans espaces autour)
export function versModifCasino(champs: ChampsCasino): ModifCasino {
	return {
		name: champs.nom.trim(),
		city: champs.ville.trim(),
		address: champs.adresse.trim(),
	};
}
