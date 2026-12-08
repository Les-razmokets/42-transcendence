import { request } from '../../lib/api';
import type { MyPayment } from '@transcendence/shared';

export function getMyPayment() {
    return request<MyPayment[]>('GET', '/payments/me');
}