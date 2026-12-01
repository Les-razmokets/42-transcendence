import { describe, it, expect } from 'vitest';
import { currentUserMock } from '../../lib/mocks/session';
import {
  canAddRole,
  canChangeRoles,
  canManageCasino,
  canRemoveMember,
  getCasinoAccess,
  hasAdminAccess,
} from './access';

const admin = { ...currentUserMock, role: 'ADMIN', memberships: [] };
const joueur = { ...currentUserMock, memberships: [] };

describe('getCasinoAccess', () => {
  it('donne le role du membership', () => {
    expect(getCasinoAccess(currentUserMock, 'casino-1')).toBe('OWNER');
    expect(getCasinoAccess(currentUserMock, 'casino-2')).toBe('FLOOR');
  });

  it("renvoie null pour un casino dont l'utilisateur n'est pas membre", () => {
    expect(getCasinoAccess(currentUserMock, 'casino-3')).toBeNull();
  });

  it('donne ADMIN a un admin, pour tous les casinos', () => {
    expect(getCasinoAccess(admin, 'casino-3')).toBe('ADMIN');
  });
});

describe('canManageCasino', () => {
  it('autorise OWNER et ADMIN', () => {
    expect(canManageCasino('OWNER')).toBe(true);
    expect(canManageCasino('ADMIN')).toBe(true);
  });

  it('refuse FLOOR et les non-membres', () => {
    expect(canManageCasino('FLOOR')).toBe(false);
    expect(canManageCasino(null)).toBe(false);
  });
});

describe('hasAdminAccess', () => {
  it("laisse entrer un membre et un admin", () => {
    expect(hasAdminAccess(currentUserMock)).toBe(true);
    expect(hasAdminAccess(admin)).toBe(true);
  });

  it('refuse un joueur sans membership', () => {
    expect(hasAdminAccess(joueur)).toBe(false);
  });
});

describe('canAddRole', () => {
  it("un OWNER n'ajoute que des FLOOR", () => {
    expect(canAddRole('OWNER', 'FLOOR')).toBe(true);
    expect(canAddRole('OWNER', 'OWNER')).toBe(false);
  });

  it('un ADMIN ajoute les deux roles', () => {
    expect(canAddRole('ADMIN', 'FLOOR')).toBe(true);
    expect(canAddRole('ADMIN', 'OWNER')).toBe(true);
  });

  it("un FLOOR et un non-membre n'ajoutent personne", () => {
    expect(canAddRole('FLOOR', 'FLOOR')).toBe(false);
    expect(canAddRole(null, 'FLOOR')).toBe(false);
  });
});

describe('canRemoveMember', () => {
  it('un OWNER retire un FLOOR mais pas un OWNER', () => {
    expect(canRemoveMember('OWNER', 'FLOOR')).toBe(true);
    expect(canRemoveMember('OWNER', 'OWNER')).toBe(false);
  });

  it('un ADMIN retire tout le monde', () => {
    expect(canRemoveMember('ADMIN', 'OWNER')).toBe(true);
  });

  it('un FLOOR ne retire personne', () => {
    expect(canRemoveMember('FLOOR', 'FLOOR')).toBe(false);
  });
});

describe('canChangeRoles', () => {
  it('reserve au ADMIN', () => {
    expect(canChangeRoles(admin)).toBe(true);
    expect(canChangeRoles(currentUserMock)).toBe(false);
  });
});
