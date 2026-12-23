import type { PublicCasino } from "@transcendence/shared";
import { request } from '@/lib/api'

export type ModifCasino = {
	name: string;
	city: string;
	address: string;
};

// adresse du casino
function chemin(casinoId: string) {
	return `/casinos/${encodeURIComponent(casinoId)}`;
}

// infos du casino
export function getCasino(casinoId: string) {
	return request<PublicCasino>('GET', chemin(casinoId));
}

// modifie le nom, la ville et l'adresse du casino
export function updateCasino(casinoId: string, modif: ModifCasino) {
	return request<PublicCasino>('PATCH', chemin(casinoId), modif);
}
