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

// adresse des tables du casino, ou d'une table si on donne son id
function chemin(casinoId: string, tableId?: string) {
	const base = `/casinos/${encodeURIComponent(casinoId)}/tables`;
	return tableId === undefined ? base : `${base}/${encodeURIComponent(tableId)}`;
}

// liste des tables du casino
export function getTables(casinoId: string) {
	return request<Table[]>('GET', chemin(casinoId));
}

// cree une table
export function createTable(casinoId: string, table: ConfigTable) {
	return request<Table>('POST', chemin(casinoId), table);
}

// change l'etat de la table : ouverte / pause et argent sur la table
export function updateTableState(casinoId: string, tableId: string, etat: EtatTable) {
	return request<Table>('PATCH', `${chemin(casinoId, tableId)}/state`, etat);
}

// une table du casino
export function getTable(casinoId: string, tableId: string) {
	return request<Table>('GET', chemin(casinoId, tableId));
}

// modifie la config de la table (nom, jeu, blindes, places)
export function updateTable(casinoId: string, tableId: string, config: ConfigTable) {
	return request<Table>('PUT', chemin(casinoId, tableId), config);
}

// supprime une table
export function deleteTable(casinoId: string, tableId: string) {
	return request<void>('DELETE', chemin(casinoId, tableId));
}

// change le statut d'une place (libre / occupee)
export function updateSeat(casinoId: string, tableId: string, seatNumber: number, status: SeatStatus) {
	return request<Table>('PATCH', `${chemin(casinoId, tableId)}/seats/${seatNumber}`, { status });
}
