import type { AdminUser, AdminUserUpdate, AdminUsersPage } from '@transcendence/shared';
import { request } from '@/lib/api';

export const PAR_PAGE = 20;

export function getUsers(page: number, recherche: string) {
	const params = new URLSearchParams({page: String(page), limit: String(PAR_PAGE)});

	if (recherche)
		params.set('search', recherche);
	return request<AdminUsersPage>('GET', `/admin/users?/${params}`);
}

export function updateUsers(id: string, modifications: AdminUserUpdate) {
	return request<AdminUser>('PATCH', `/admin/users/${encodeURIComponent(id)}`, modifications);
}

export function deleteUser(id: string) {
	return request<void>('DELETE',  `/admin/users/${encodeURIComponent(id)}`);
}
