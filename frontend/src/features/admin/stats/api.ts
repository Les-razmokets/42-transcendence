import type { CasinoStats } from '@transcendence/shared';
import { ApiError, request } from '@/lib/api';

export type FiltresStats = {
	du: string;
	au: string;
	table: string;
};

// from / to / tableId, seulement s'ils sont remplis (la meme query pour les stats et l'export)
function query(filtres: FiltresStats): string {
	const params = new URLSearchParams();
	if (filtres.du)
		params.set('from', filtres.du);
	if (filtres.au)
		params.set('to', filtres.au);
	if (filtres.table)
		params.set('tableId', filtres.table);
	const texte = params.toString();
	return texte ? `?${texte}` : '';
}

// adresse des stats du casino
function base(casinoId: string): string {
	return `/casinos/${encodeURIComponent(casinoId)}/stats`;
}

// stats du casino pour la periode et la table choisies
export function getStats(casinoId: string, filtres: FiltresStats) {
	return request<CasinoStats>('GET', `${base(casinoId)}${query(filtres)}`);
}

// meme prefixe que lib/api.ts
const API = import.meta.env.VITE_API_URL ?? '/api';

// adresse complete du CSV (avec le prefixe de l'api)
export function lienExport(casinoId: string, filtres: FiltresStats): string {
	return `${API}${base(casinoId)}/export${query(filtres)}`;
}

// telecharge le CSV nous-memes (et pas par un simple lien) pour pouvoir afficher une erreur :
// session expiree (401), trop de requetes (429), serveur (500)…
export async function telechargerExport(
	casinoId: string,
	filtres: FiltresStats,
): Promise<{ contenu: Blob; nom: string }> {
	const res = await fetch(lienExport(casinoId, filtres), { credentials: 'include' });
	if (!res.ok)
		throw new ApiError(res.status, res.statusText);
	// le backend donne le nom dans Content-Disposition : attachment; filename="stats_….csv"
	const disposition = res.headers.get('content-disposition') ?? '';
	const nom = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'stats.csv';
	return { contenu: await res.blob(), nom };
}
