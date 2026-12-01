import type { CasinoRole, PublicMember } from "@transcendence/shared";
import { request } from "@/lib/api";

function chemin(casinoId: string, pseudo?: string) {
	const base = `/casinos/${encodeURIComponent(casinoId)}/members`;
	return pseudo === undefined ? base : `${base}/${encodeURIComponent(pseudo)}`
}

export function getMembers(casinoId: string) {
	return request<PublicMember[]>('GET', `${chemin(casinoId)}?limit=100`);
}

export function addMember(casinoId: string, pseudo: string, role: CasinoRole) {
	return request<PublicMember>('POST', chemin(casinoId), {pseudo, role});
}

export function removeMember(casinoId: string, pseudo: string) {
	return request<void>('DELETE', chemin(casinoId, pseudo));
}

export function changeMemberRole(casinoId: string, pseudo: string, role: CasinoRole) {
	return request<PublicMember>('PATCH', chemin(casinoId, pseudo), {role});
}
