import type { FloorReservation, Reservation } from '@transcendence/shared';
import { request } from '@/lib/api';

export type ActionReservation = 'seat' | 'leave' | 'no-show';

function chemin(casinoId: string) {
	return `/casinos/${encodeURIComponent(casinoId)}/reservations`;
}

export function getReservations(casinoId: string, jour: string) {
	return request<FloorReservation[]>('GET', `${chemin(casinoId)}?day=${encodeURIComponent(jour)}`);
}

export function changerReservation(casinoId: string, reservationId: string, action: ActionReservation) {
	return request<Reservation>('POST', `${chemin(casinoId)}/${encodeURIComponent(reservationId)}/${action}`);
}
