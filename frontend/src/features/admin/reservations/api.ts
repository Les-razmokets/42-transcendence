import type { FloorReservation, Reservation } from '@transcendence/shared';
import { request } from '@/lib/api';

export type ActionReservation = 'seat' | 'leave' | 'no-show';

// adresse des reservations du casino
function chemin(casinoId: string) {
	return `/casinos/${encodeURIComponent(casinoId)}/reservations`;
}

// reservations du casino pour un jour (AAAA-MM-JJ)
export function getReservations(casinoId: string, jour: string) {
	return request<FloorReservation[]>('GET', `${chemin(casinoId)}?day=${encodeURIComponent(jour)}`);
}

// action sur une reservation : seat (installer), leave (depart) ou no-show (absent)
export function changerReservation(casinoId: string, reservationId: string, action: ActionReservation) {
	return request<Reservation>('POST', `${chemin(casinoId)}/${encodeURIComponent(reservationId)}/${action}`);
}
