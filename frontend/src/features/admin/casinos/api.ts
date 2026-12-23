import type { AdminCasino, PublicCasino } from "@transcendence/shared";
import { request } from '@/lib/api';

export type NouveauCasino = {
	name: string;
	city: string;
	address: string;
};

// liste des casinos (100 max)
export function getCasinos() {
	return request<PublicCasino[]>('GET', '/casinos?limit=100');
}

// cree un casino
export function createCasino(casino: NouveauCasino) {
	return request<AdminCasino>('POST', '/casinos', casino);
}

// supprime un casino
export function deleteCasino(casinoId: string) {
	return request<void>('DELETE', `/casinos/${encodeURI(casinoId)}`);
}
