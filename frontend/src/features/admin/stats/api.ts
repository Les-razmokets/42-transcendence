import type { CasinoStats } from '@transcendence/shared';
import { request } from '@/lib/api';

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

function base(casinoId: string): string {
	return `/casinos/${encodeURIComponent(casinoId)}/stats`;
}

export function getStats(casinoId: string, filtres: FiltresStats) {
	return request<CasinoStats>('GET', `${base(casinoId)}${query(filtres)}`);
}

// adresse du CSV, pour un lien <a download> : le navigateur envoie le cookie tout seul
const API = import.meta.env.VITE_API_URL ?? '/api';

export function lienExport(casinoId: string, filtres: FiltresStats): string {
	return `${API}${base(casinoId)}/export${query(filtres)}`;
}
