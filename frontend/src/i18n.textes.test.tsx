// Étape 6 du doc i18n : plus aucun texte affiché qui échappe à la traduction.
// (La 404 et la page compte sont couvertes par le test 12 de i18n.ui.test.tsx.)
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, RouterProvider, createMemoryRouter } from 'react-router';
import type { MyProfileWithMemberships } from '@transcendence/shared';
import i18n from '@/lib/i18n';
import { ApiError } from '@/lib/api';
import { RegisterPage } from '@/features/auth/register/RegisterPage';
import { AdminHomePage } from '@/features/admin/AdminPages';
import { ErreurPage } from './features/erreur/ErreurPage';
import { inscription } from '@/features/auth/api';
import { LANGUES, CLE_BRUTE, valeur } from '@/test/i18n-outils';
// Import statique (et non `await import()` dans le test) : charger toute l'app prend ~1 s,
// et sous la charge de la suite complète ça dépassait parfois le délai de 5 s d'un test.
// À l'import, la durée ne compte pas dans ce délai.
import { router as routeurApp } from '@/Routes';

vi.mock('@/features/auth/api', () => ({ inscription: vi.fn(), login: vi.fn() }));

let utilisateur: MyProfileWithMemberships | null = null;
vi.mock('@/lib/session/contexte', async (original) => ({
  ...(await original<typeof import('@/lib/session/contexte')>()),
  useSession: () => ({ user: utilisateur, load: false, connect: vi.fn(), disconnect: vi.fn() }),
}));

beforeEach(async () => {
  utilisateur = null;
  await i18n.changeLanguage('fr');
});

afterAll(async () => {
  await i18n.changeLanguage('fr');
});

describe("page d'erreur (errorElement)", () => {
  function Explose(): never {
    throw new Error('boum');
  }

  function afficherErreur() {
    const router = createMemoryRouter(
      [{ path: '/', element: <Explose />, errorElement: <ErreurPage /> }],
      { initialEntries: ['/'] },
    );
    return render(<RouterProvider router={router} />);
  }

  it.each(LANGUES)('en %s : message traduit, jamais la page par défaut de React Router', async (lng) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await i18n.changeLanguage(lng);
    const { container } = afficherErreur();

    expect(screen.queryByText(/Unexpected Application Error/i)).toBeNull();
    expect(screen.queryByText('boum')).toBeNull();
    const texte = container.textContent ?? '';
    expect(texte.trim()).not.toBe('');
    expect(texte.split(/\s{2,}|\n/).filter((t) => CLE_BRUTE.test(t.trim()))).toEqual([]);
    vi.mocked(console.error).mockRestore();
  });

  it('le texte change avec la langue', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const textes = new Set<string>();
    for (const lng of LANGUES) {
      await i18n.changeLanguage(lng);
      const { container, unmount } = afficherErreur();
      textes.add(container.textContent ?? '');
      unmount();
    }
    expect(textes.size).toBe(3);
    vi.mocked(console.error).mockRestore();
  });

  it("propose un lien pour revenir à l'accueil", () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    afficherErreur();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/');
    vi.mocked(console.error).mockRestore();
  });

  it('chaque route racine de l’app déclare la page d’erreur', () => {
    const sansErreur = routeurApp.routes.filter((r) => !r.errorElement).map((r) => r.path);
    expect(sansErreur).toEqual([]);
  });
});

describe("inscription : erreur 400 du backend", () => {
  const MESSAGE_BACKEND = 'birthDate must be a valid ISO 8601 date string';

  async function soumettreAvec400() {
    vi.mocked(inscription).mockRejectedValue(new ApiError(400, MESSAGE_BACKEND));
    render(
      <MemoryRouter initialEntries={['/register']}>
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
        </Routes>
      </MemoryRouter>,
    );
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(valeur('fr', 'inscription.prenom')), 'Dusan');
    await user.type(screen.getByLabelText(valeur('fr', 'inscription.nom')), 'Fama');
    await user.type(screen.getByLabelText(valeur('fr', 'inscription.pseudo')), 'dusan');
    await user.type(screen.getByLabelText(valeur('fr', 'inscription.email')), 'dusan@exemple.ch');
    await user.type(screen.getByLabelText(valeur('fr', 'inscription.motDePasse')), 'MotDePasse1!');
    await user.type(screen.getByLabelText(valeur('fr', 'inscription.confirmation')), 'MotDePasse1!');
    fireEvent.change(screen.getByLabelText(valeur('fr', 'inscription.dateNaissance')), {
      target: { value: '2000-01-01' },
    });
    await user.click(screen.getByRole('button', { name: valeur('fr', 'inscription.creer') }));
  }

  it("n'affiche jamais le message brut du backend", async () => {
    await soumettreAvec400();
    expect(await screen.findByText(valeur('fr', 'inscription.erreurDonnees'))).toBeInTheDocument();
    expect(screen.queryByText(MESSAGE_BACKEND)).toBeNull();
  });

  it('le message affiché existe dans les 3 langues et diffère de l’une à l’autre', () => {
    const messages = LANGUES.map((lng) => valeur(lng, 'inscription.erreurDonnees'));
    expect(new Set(messages).size).toBe(3);
  });
});

describe('admin : rôle dans la liste des casinos', () => {
  it("affiche le rôle traduit, pas l'enum brut", () => {
    utilisateur = {
      id: 'user-1',
      email: 'floor@exemple.ch',
      pseudo: 'floor',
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
    render(
      <MemoryRouter>
        <AdminHomePage />
      </MemoryRouter>,
    );

    const lien = screen.getByRole('link', { name: /Casino du lac/ });
    expect(lien).toHaveTextContent(valeur('fr', 'admin.membres.role.FLOOR'));
    expect(lien.textContent).not.toMatch(/\bFLOOR\b/);
  });
});
