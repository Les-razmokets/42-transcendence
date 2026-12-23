import { getLocale } from '@/lib/format';
import { jourCasino } from '../reservations/dates';

export const JOURS_DEFAUT = 30;
export const JOURS_MAX = 92;   // meme limite que le backend (stats-period.ts)

// decale un jour 'AAAA-MM-JJ' de n jours. Calcul a midi UTC : aucun piege avec l'heure d'ete
export function decalerJour(jour: string, n: number): string {
	const d = new Date(`${jour}T12:00:00Z`);
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
}

// nombre de jours de du a au, les deux compris (du = au -> 1 jour)
export function nombreDeJours(du: string, au: string): number {
	const ecart = Date.parse(`${au}T12:00:00Z`) - Date.parse(`${du}T12:00:00Z`);
	return Math.round(ecart / 86_400_000) + 1;
}

// les 30 dernieres journees de casino, aujourd'hui compris (comme le backend sans filtre)
export function periodeParDefaut(maintenant: Date): { du: string; au: string } {
	const au = jourCasino(maintenant);
	return { du: decalerJour(au, -(JOURS_DEFAUT - 1)), au };
}

// memes regles que le backend : on evite une requete qu'il refuserait (400)
export function periodeValide(du: string, au: string): boolean {
	if (!du || !au)
		return false;
	const jours = nombreDeJours(du, au);
	return jours >= 1 && jours <= JOURS_MAX;
}

// taux entre 0 et 1 -> pourcentage arrondi, dans la langue du site (0.25 -> 25%)
export function formaterPourcentage(taux: number): string {
	return new Intl.NumberFormat(getLocale(), { style: 'percent', maximumFractionDigits: 0 }).format(taux);
}

// '2026-12-20' -> '20.12.2026', dans la langue choisie
export function formaterJour(jour: string): string {
	return new Intl.DateTimeFormat(getLocale(), {
		day: '2-digit',
		month: '2-digit',
		year: 'numeric',
		timeZone: 'UTC',
	}).format(new Date(`${jour}T12:00:00Z`));
}

// longueur d'une barre de graphique, en % de la plus grande (0 a 100).
// Valeur negative (plus de remboursements que d'encaissements) : barre vide. max <= 0 : rien a dessiner
export function proportion(valeur: number, max: number): number {
	if (max <= 0)
		return 0;
	return Math.min(100, Math.max(0, (valeur / max) * 100));
}
