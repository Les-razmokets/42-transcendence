import { request } from '../../lib/api';
import type { Table, PublicCasino } from '@transcendence/shared';

export function getTable(casinoId: string, tableId: string) {
    return request<Table>('GET', `/casinos/${casinoId}/tables/${tableId}`);
}

export function getCasino(id: string) {
    return request<PublicCasino>('GET', `/casinos/${id}`);
}
