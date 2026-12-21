import { getLocale } from '@/lib/format';
import { jourCasino } from '../reservations/dates';

export const JOURS_DEFAUT = 30;
export const JOURS_MAX = 92;

//decale le jour de n jour
export function decalerJour(jour: string, n: number): string {
	const d = new Date(`${jour}T12:00:00Z`);
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
}

//nombre de jours de du a au
export function nombreDeJours(du: string, au: string): number {
	const ecart = Date.parse(`${au}T12:00:00Z`) - Date.parse(`${du}T12:00:00Z`);
	return Math.round(ecart / 86_400_000) + 1;
}

export function periodeParDefaut(maintenant: Date): {du: string; au: string} {
	const au = jourCasino(maintenant);
	return {du: decalerJour(au, -(JOURS_DEFAUT - 1)), au};
}

export function periodeValide(du: string, au: string): boolean {
	if (!du || !au)
		return false;
	const jours = nombreDeJours(du, au);
	return jours >= 1 && jours <= JOURS_MAX;
}

export function formaterPourcentage(taux: number): string {
	return new Intl.NumberFormat(getLocale(), {style: 'percent', maximumFractionDigits: 0}).format(taux);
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
