import type { CasinoRole, PublicMember } from "@transcendence/shared";
import { request } from "@/lib/api";

// adresse des membres du casino, ou d'un membre si on donne son pseudo
function chemin(casinoId: string, pseudo?: string) {
	const base = `/casinos/${encodeURIComponent(casinoId)}/members`;
	return pseudo === undefined ? base : `${base}/${encodeURIComponent(pseudo)}`
}

// liste des membres du casino (100 max)
export function getMembers(casinoId: string) {
	return request<PublicMember[]>('GET', `${chemin(casinoId)}?limit=100`);
}

// ajoute un membre avec son role
export function addMember(casinoId: string, pseudo: string, role: CasinoRole) {
	return request<PublicMember>('POST', chemin(casinoId), {pseudo, role});
}

// retire un membre du casino
export function removeMember(casinoId: string, pseudo: string) {
	return request<void>('DELETE', chemin(casinoId, pseudo));
}

// change le role d'un membre
export function changeMemberRole(casinoId: string, pseudo: string, role: CasinoRole) {
	return request<PublicMember>('PATCH', chemin(casinoId, pseudo), {role});
}
