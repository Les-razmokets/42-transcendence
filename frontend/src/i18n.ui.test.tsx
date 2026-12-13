// Tests 9, 12 et 13 du doc i18n : ce que l'utilisateur voit à l'écran.
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import type { MyProfileWithMemberships } from '@transcendence/shared';
import i18n from '@/lib/i18n';
import { SessionContext, type Session } from '@/lib/session/contexte';
import { LoginPage } from '@/features/auth/LoginPage';
import { NotFoundPage } from '@/features/erreur/NotFoundPage';
import { AccountPage } from '@/features/account/AccountPage';
import {
  LANGUES,
  NOMS_LANGUES,
  CLE_BRUTE,
  aplatir,
  lireLocale,
  valeur,
  choisirLangue,
  optionsVisibles,
  trouverSelecteur,
  type Langue,
} from '@/test/i18n-outils';

vi.mock('@/features/auth/api', () => ({ login: vi.fn() }));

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
  memberships: [],
};

let utilisateur: MyProfileWithMemberships | null = null;
const session = (): Session => ({ user: utilisateur, load: false, connect: vi.fn(), disconnect: vi.fn() });

vi.mock('@/lib/session/contexte', async (original) => ({
  ...(await original<typeof import('@/lib/session/contexte')>()),
  useSession: () => session(),
}));

function afficher(chemin: string, element: React.ReactNode) {
  return render(
    <SessionContext.Provider value={session()}>
      <MemoryRouter initialEntries={[chemin]}>
        <Routes>
          <Route path={chemin} element={element} />
        </Routes>
      </MemoryRouter>
    </SessionContext.Provider>,
  );
}

function textesVisibles(conteneur: HTMLElement): string[] {
  const textes: string[] = [];
  const parcours = document.createTreeWalker(conteneur, NodeFilter.SHOW_TEXT);
  while (parcours.nextNode()) {
    const t = parcours.currentNode.textContent?.trim();
    if (t) textes.push(t);
  }
  for (const el of conteneur.querySelectorAll('[aria-label],[placeholder],[alt],[title]'))
    for (const attr of ['aria-label', 'placeholder', 'alt', 'title'])
      if (el.getAttribute(attr)) textes.push(el.getAttribute(attr)!);
  return textes;
}

beforeEach(async () => {
  utilisateur = null;
  await i18n.changeLanguage('fr');
});

afterAll(async () => {
  await i18n.changeLanguage('fr');
});

// SKIP temporaire : le sélecteur de langue sera placé sur LoginPage et AccountPage en tout dernier
// (décision d'équipe). Retirer le .skip au moment du placement.
describe.skip('9. changement de langue sur la page de connexion', () => {
  it('passer en allemand traduit titre, champs et bouton, sans rechargement', async () => {
    const user = userEvent.setup();
    afficher('/login', <LoginPage />);
    expect(screen.getByRole('heading', { name: valeur('fr', 'connexion.titre') })).toBeInTheDocument();

    await choisirLangue(user, 'de');

    expect(screen.getByRole('heading', { name: valeur('de', 'connexion.titre') })).toBeInTheDocument();
    expect(screen.getByLabelText(valeur('de', 'connexion.email'))).toBeInTheDocument();
    expect(screen.getByLabelText(valeur('de', 'connexion.motDePasse'))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: valeur('de', 'connexion.seConnecter') })).toBeInTheDocument();
  });

  it('après le passage en allemand, plus aucun texte français de la page', async () => {
    const user = userEvent.setup();
    const { container } = afficher('/login', <LoginPage />);
    await choisirLangue(user, 'de');

    const fr = aplatir(lireLocale('fr')!.connexion as never);
    const de = aplatir(lireLocale('de')!.connexion as never);
    const restes = textesVisibles(container).filter((t) =>
      Object.keys(fr).some((cle) => fr[cle] === t && de[cle] !== t),
    );
    expect(restes).toEqual([]);
  });

  it('le choix fait sur la page de connexion est bien appliqué à toute l’app', async () => {
    const user = userEvent.setup();
    afficher('/login', <LoginPage />);
    await choisirLangue(user, 'en');
    expect(i18n.resolvedLanguage).toBe('en');
  });
});

describe('12. plus de texte en dur', () => {
  const PAGES: [string, string, () => React.ReactNode][] = [
    ['404', '/introuvable', () => <NotFoundPage />],
    ['compte', '/account', () => <AccountPage />],
  ];

  // SKIP temporaire pour la page compte : elle est refaite dans une autre PR.
  // Quand elle est mergée, remettre PAGES ici à la place de PAGES_PRETES.
  const PAGES_PRETES = PAGES.filter(([nom]) => nom !== 'compte');
  it.skip('page compte : un texte différent dans chacune des 3 langues', () => {});

  it.each(PAGES_PRETES)('page %s : un texte différent dans chacune des 3 langues', async (_nom, chemin, page) => {
    utilisateur = joueur;
    const rendus: Record<Langue, string> = { fr: '', en: '', de: '' };
    for (const lng of LANGUES) {
      await i18n.changeLanguage(lng);
      const { container, unmount } = afficher(chemin, page());
      rendus[lng] = textesVisibles(container).join(' | ');
      unmount();
    }
    expect(rendus.fr).not.toBe('');
    expect(new Set(Object.values(rendus)).size).toBe(3);
  });

  it.each(PAGES)('page %s : aucune clé brute affichée', async (_nom, chemin, page) => {
    utilisateur = joueur;
    for (const lng of LANGUES) {
      await i18n.changeLanguage(lng);
      const { container, unmount } = afficher(chemin, page());
      expect(textesVisibles(container).filter((t) => CLE_BRUTE.test(t))).toEqual([]);
      unmount();
    }
  });
});

// SKIP temporaire : le sélecteur de langue sera placé sur LoginPage et AccountPage en tout dernier
// (décision d'équipe). Retirer le .skip au moment du placement.
describe.skip('13. sélecteur de langue', () => {
  it('présent et utilisable sans être connecté (page de connexion)', async () => {
    const user = userEvent.setup();
    afficher('/login', <LoginPage />);
    expect(trouverSelecteur()).toBeInTheDocument();
    await choisirLangue(user, 'de');
    expect(i18n.resolvedLanguage).toBe('de');
  });

  // Décision d'équipe : le sélecteur n'est que sur la page de connexion et sur la page compte.
  it('présent une fois connecté (page compte)', async () => {
    utilisateur = joueur;
    const user = userEvent.setup();
    afficher('/account', <AccountPage />);
    expect(trouverSelecteur()).toBeInTheDocument();
    await choisirLangue(user, 'en');
    expect(i18n.resolvedLanguage).toBe('en');
  });

  it.each(LANGUES)('interface en %s : chaque langue reste écrite dans sa propre langue', async (lng) => {
    await i18n.changeLanguage(lng);
    const user = userEvent.setup();
    afficher('/login', <LoginPage />);
    expect((await optionsVisibles(user)).sort()).toEqual(Object.values(NOMS_LANGUES).sort());
  });
});
