import type { CasinoRole, MyProfileWithMemberships } from '@transcendence/shared';

// ce que l'utilisateur est pour un casino: ADMIN (tous les casinos),
// son rôle dans le casino ou null s'il n'en fait pas partie
export type CasinoAccess = 'ADMIN' | CasinoRole | null;

// acces de l'utilisateur a ce casino (voir CasinoAccess au-dessus)
export function getCasinoAccess(user: MyProfileWithMemberships, casinoId: string): CasinoAccess {
  if (user.role === 'ADMIN') return 'ADMIN';
  const membership = user.memberships.find((m) => m.casinoId === casinoId);
  return membership?.role ?? null;
}

// reglages, creation et suppression de tables: OWNER du casino ou ADMIN
export function canManageCasino(access: CasinoAccess): boolean {
  return access === 'OWNER' || access === 'ADMIN';
}

// peut entrer dans l'espace admin: ADMIN, ou membre d'au moins un casino
export function hasAdminAccess(user: MyProfileWithMemberships): boolean {
  return user.role === 'ADMIN' || user.memberships.length > 0;
}

// ajouter un membre avec ce role: un OWNER n'ajoute que des FLOOR, un ADMIN ajoute les deux
export function canAddRole(access: CasinoAccess, role: CasinoRole): boolean {
  if (access === 'ADMIN') return true;
  return access === 'OWNER' && role === 'FLOOR';
}

// retirer un membre: un OWNER ne retire que des FLOOR, un ADMIN retire tout le monde
export function canRemoveMember(access: CasinoAccess, memberRole: CasinoRole): boolean {
  if (access === 'ADMIN') return true;
  return access === 'OWNER' && memberRole === 'FLOOR';
}

// changer le role d'un membre: ADMIN seulement
export function canChangeRoles(user: MyProfileWithMemberships): boolean {
  return user.role === 'ADMIN';
}
