import { request } from '../../lib/api';
import type { Table, PublicCasino, CreatePaymentResponse, Reservation, MyPayment } from '@transcendence/shared';

export function getTable(casinoId: string, tableId: string) {
    return request<Table>('GET', `/casinos/${casinoId}/tables/${tableId}`);
}

export function getCasino(id: string) {
    return request<PublicCasino>('GET', `/casinos/${id}`);
}

export function createReservation(seatId: string, arrivalAt: Date) {
    return request<Reservation>('POST', '/reservations', {
        seatId,
        arrivalAt: arrivalAt.toISOString(),
    })
}

//stripe
export function createPayment(reservationId: string, amount: number) {
    return request<CreatePaymentResponse>('POST', `/reservations/${reservationId}/payment`, { amount });
}

export function getMyReservations() {
    return request<Reservation[]>('GET', '/reservations');
}

export function getMyPayments() {
    return request<MyPayment[]>('GET', '/payments/me');
}
