import type { PublicCasino } from "@transcendence/shared";
import { request } from '@/lib/api'

export type ModifCasino = {
	name: string;
	city: string;
	address: string;
};

function chemin(casinoId: string) {
	return `/casinos/${encodeURIComponent(casinoId)}`;
}

export function getCasino(casinoId: string) {
	return request<PublicCasino>('GET', chemin(casinoId));
}

export function updateCasino(casinoId: string, modif: ModifCasino) {
	return request<PublicCasino>('PATCH', chemin(casinoId), modif);
}
