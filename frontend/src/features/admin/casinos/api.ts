import type { AdminCasino, PublicCasino } from "@transcendence/shared";
import { request } from '@/lib/api';

export type NouveauCasino = {
	name: string;
	city: string;
	address: string;
};

export function getCasinos() {
	return request<PublicCasino[]>('GET', '/casinos?limit=100');
}

export function createCasino(casino: NouveauCasino) {
	return request<AdminCasino>('POST', '/casinos', casino);
}

export function deleteCasino(casinoId: string) {
	return request<void>('DELETE', `/casinos/${encodeURI(casinoId)}`);
}
