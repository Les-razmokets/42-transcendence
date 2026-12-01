import type { PokerVariant, Table, TableStatus } from '@transcendence/shared';
import { request } from '@/lib/api';

export type NouvelleTable = {
	name: string;
	variant: PokerVariant;
	smallBlind: number;
	bigBlind: number;
	maxSeats: number;
};

export type EtatTable = {
	status?: TableStatus;
	moneyOnTable?: number;
}

function chemin(casinoId: string, tableId?: string) {
	const base = `/casinos/${encodeURIComponent(casinoId)}/tables`;
	return tableId === undefined ? base : `${base}/${encodeURIComponent(tableId)}`;
}

export function getTables(casinoId: string) {
	return request<Table[]>('GET', chemin(casinoId));
}

export function createTable(casinoId: string, table: NouvelleTable) {
	return request<Table>('POST', chemin(casinoId), table);
}

export function updateTableState(casinoId: string, tableId: string, etat: EtatTable) {
	return request<Table>('PATCH', `${chemin(casinoId, tableId)}/state`, etat);
}
