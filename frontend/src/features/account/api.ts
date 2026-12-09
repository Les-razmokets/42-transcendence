import { request } from '../../lib/api';
import type { MyPayment, Reservation } from '@transcendence/shared';

export function getMyPayment() {
    return request<MyPayment[]>('GET', '/payments/me');
}

export function cancelReservation(id: string) {
    return request<Reservation>('DELETE', `/reservations/${id}`);
}