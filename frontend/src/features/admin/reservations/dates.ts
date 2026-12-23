import { getLocale } from "@/lib/format";

const FUSEAU = 'Europe/Paris';
const HEURE_FERMETURE = 5;

const formatParties = new Intl.DateTimeFormat('en-CA', {
	timeZone: FUSEAU,
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
	hour: 'numeric',
	hourCycle: 'h23',
});

// heure d'une date iso (heure de Paris), dans la langue du site
export function formaterHeure(iso: string): string {
	const formatHeure = new Intl.DateTimeFormat(getLocale(), {
		timeZone: FUSEAU,
		hour: '2-digit',
		minute: '2-digit',
	});
	return formatHeure.format(new Date(iso));
}

// jour du casino pour cet instant : avant 5h, on est encore sur le jour d'avant
export function jourCasino(instant: Date): string {
	const parties = formatParties.formatToParts(instant);
	// lit une partie de la date (annee, mois, jour, heure) en nombre
	const lire = (type: Intl.DateTimeFormatPartTypes) =>
		Number(parties.find((p) => p.type === type)?.value);

	let jour = lire('day');
	if (lire('hour') < HEURE_FERMETURE)
		jour -= 1;
	return new Date(Date.UTC(lire('year'), lire('month') - 1, jour)).toISOString().slice(0,10);
}

// vrai si l'heure d'arrivee est deja passee
export function arriveePassee(iso: string, maintenant: Date): boolean {
	return new Date(iso) <= maintenant;
}
