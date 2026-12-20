import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { MyProfileWithMemberships } from '@transcendence/shared';
import '@/lib/i18n';
import { SessionContext, type Session } from '@/lib/session/contexte';
import { Layout } from './Layout';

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
  memberships: [{ casinoId: 'casino-1', casinoName: 'Casino du lac', role: 'FLOOR' }],
};

function renderLayout(user: MyProfileWithMemberships | null, url = '/') {
  const valeur: Session = {
    user,
    load: false,
    sortieVolontaire: false,
    connect: vi.fn(),
    disconnect: vi.fn(),
  };

  // data router : Layout lit le handle des routes avec useMatches
  const router = createMemoryRouter(
    [
      {
        element: <Layout />,
        children: [
          { path: '/', element: <p>Page lobby</p> },
          {
            path: '/account/parametres',
            element: <p>Page paramètres</p>,
            handle: { titre: 'compte.parametres.titre', details: 'entete.monCompte', retour: '/account' },
          },
        ],
      },
    ],
    { initialEntries: [url] },
  );

  return render(
    <SessionContext.Provider value={valeur}>
      <RouterProvider router={router} />
    </SessionContext.Provider>,
  );
}

describe('Layout', () => {
  it("affiche la page de l'URL dans le <main>", () => {
    renderLayout(joueur);

    expect(screen.getByRole('main')).toHaveTextContent('Page lobby');
  });

  it("affiche l'en-tête avec les initiales de l'utilisateur", () => {
    renderLayout(joueur);

    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Mon compte' })).toHaveTextContent('JD');
  });

  it("le lien de l'avatar mène à /account", () => {
    renderLayout(joueur);

    expect(screen.getByRole('link', { name: 'Mon compte' })).toHaveAttribute('href', '/account');
  });

  it("n'affiche rien si personne n'est connecté", () => {
    const { container } = renderLayout(null);

    expect(container).toBeEmptyDOMElement();
  });

  it('affiche un seul en-tête (logo) sur une page sans handle', () => {
    renderLayout(joueur);

    expect(screen.getAllByRole('banner')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Retour à mon compte' })).not.toBeInTheDocument();
  });

  it('sur un écran de navigation, ajoute l’en-tête mobile avec le titre et le retour', () => {
    renderLayout(joueur, '/account/parametres');

    // les deux en-têtes sont dans la page, le CSS n'en montre qu'un selon la taille d'écran
    expect(screen.getAllByRole('banner')).toHaveLength(2);
    expect(screen.getByText('Paramètres')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retour à mon compte' })).toBeInTheDocument();
  });
});
