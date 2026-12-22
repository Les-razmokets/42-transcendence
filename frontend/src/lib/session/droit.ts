import { Role, type MyProfileWithMemberships } from "@transcendence/shared";

// reserver et payer : role USER seulement, comme @Roles(Role.USER) cote back.
// null (pas connecte) : non.
export function peutReserver(user: MyProfileWithMemberships | null): boolean {
  return user?.role === Role.USER;
}