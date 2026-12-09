import type { PokerVariant, Table, TableStatus, SeatStatus } from '@transcendence/shared';
import { request } from '@/lib/api';

export type ConfigTable = {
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

export function createTable(casinoId: string, table: ConfigTable) {
	return request<Table>('POST', chemin(casinoId), table);
}

export function updateTableState(casinoId: string, tableId: string, etat: EtatTable) {
	return request<Table>('PATCH', `${chemin(casinoId, tableId)}/state`, etat);
}

export function getTable(casinoId: string, tableId: string) {
	return request<Table>('GET', chemin(casinoId, tableId));
}

export function updateTable(casinoId: string, tableId: string, config: ConfigTable) {
	return request<Table>('PUT', chemin(casinoId, tableId), config);
}

export function deleteTable(casinoId: string, tableId: string) {
	return request<void>('DELETE', chemin(casinoId, tableId));
}

export function updateSeat(casinoId: string, tableId: string, seatNumber: number, status: SeatStatus) {
	return request<Table>('PATCH', `${chemin(casinoId, tableId)}/seats/${seatNumber}`, { status });
}
