import { request } from '../../lib/api';
import type { MyPayment, Reservation, MyProfileWithMemberships, ExportMyProfileComplete } from '@transcendence/shared';

export type ModifProfil = Partial<{
    firstName: string;
    lastName: string;
    pseudo: string;
    phone: string | null;
}>

export function getMyPayment() {
    return request<MyPayment[]>('GET', '/payments/me');
}

export function cancelReservation(id: string) {
    return request<Reservation>('DELETE', `/reservations/${id}`);
}

export function updateMe(modif: ModifProfil) {
    return request<MyProfileWithMemberships>('PATCH', '/users/me', modif);
}

export function exportMe() {
    return request<ExportMyProfileComplete>('GET', '/users/me/export');
}

export function deleteMe(password?: string) {
    return request<void>('DELETE', '/users/me', password === undefined ? {} : { password });
}