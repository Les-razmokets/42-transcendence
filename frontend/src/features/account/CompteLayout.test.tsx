import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import '@/lib/i18n';
import type { MyProfileWithMemberships } from '@transcendence/shared';
import { CompteLayout } from './CompteLayout';

/*
 * Menu « Mon compte » : en plus des pages du compte, deux entrées
 * vers les pages légales DU COMPTE (/account/privacy et /account/terms),
 * pour rester dans l'application (en-tête, menu, retour vers /account).
 * Les pages publiques /privacy et /terms sont pour les visiteurs non connectés.
 */

const joueur: MyProfileWithMemberships = {
  id: 'user-1',
  email: 'joueur@exemple.ch',
  pseudo: 'joueur',
  firstName: 'Jean',
  lastName: 'Dupont',
  phone: null,
  birthDate: '1990-01-01T00:00:00.000Z',
  role: 'USER',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
  hasPassword: true,
  memberships: [],
};

vi.mock('@/lib/session/contexte', () => ({
  useSession: () => ({ user: joueur, load: false, connect: vi.fn(), disconnect: vi.fn() }),
}));

function renderCompte() {
  return render(
    <MemoryRouter initialEntries={['/account']}>
      <Routes>
        <Route path="/account" element={<CompteLayout />}>
          <Route index element={<p>Mes réservations</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('CompteLayout, liens légaux', () => {
  it('a une entrée « Politique de confidentialité » vers /account/privacy', () => {
    renderCompte();
    expect(screen.getByRole('link', { name: /Politique de confidentialité/ })).toHaveAttribute('href', '/account/privacy');
  });

  it("a une entrée « Conditions d'utilisation » vers /account/terms", () => {
    renderCompte();
    expect(screen.getByRole('link', { name: /Conditions d'utilisation/ })).toHaveAttribute('href', '/account/terms');
  });

  it('ne renvoie plus vers les pages publiques /privacy et /terms', () => {
    renderCompte();
    const liens = screen.getAllByRole('link').map((lien) => lien.getAttribute('href'));
    expect(liens).not.toContain('/privacy');
    expect(liens).not.toContain('/terms');
  });

  it('garde les entrées existantes du compte', () => {
    renderCompte();
    const liens = screen.getAllByRole('link').map((lien) => lien.getAttribute('href'));
    expect(liens).toEqual(expect.arrayContaining(['/account', '/account/informations', '/account/parametres']));
  });
});
