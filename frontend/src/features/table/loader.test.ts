import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { LoaderFunctionArgs } from 'react-router';
import { request } from '@/lib/api';
import { casino, tables } from '@/lib/mocks/lobby';
import { loadTable } from './loader';

/*
 * loadTable (ticket « console propre »). React Router lance les loaders AVANT de
 * rendre les composants, donc avant que SafeRoute redirige vers /login. Un
 * visiteur déconnecté qui ouvre le lien d'une table ne doit déclencher AUCUN
 * appel aux routes privées (chaque 401 s'affiche en rouge dans la console).
 *
 * Le loader reste (la transition de vue lobby → table a besoin des données avant
 * l'affichage) : il demande d'abord GET /auth/session, qui ne répond jamais 401.
 */

// le loader précharge le code 3D : inutile (et lent) de charger Three.js dans les tests
vi.mock('@/three', () => ({ chargerScene: () => Promise.resolve() }));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  request: vi.fn(),
}));

const joueur = {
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
const table = tables[0];
const CHEMIN_TABLE = `/casinos/${casino.id}/tables/${table.id}`;
const CHEMIN_CASINO = `/casinos/${casino.id}`;

// Le faux back : répond selon le chemin demandé
function back(session: { user: typeof joueur | null }) {
  vi.mocked(request).mockImplementation(async (_methode: string, chemin: string) => {
    if (chemin === '/auth/session') return session;
    if (chemin === CHEMIN_TABLE) return table;
    if (chemin === CHEMIN_CASINO) return casino;
    throw new Error(`appel inattendu : ${chemin}`);
  });
}

const args = () =>
  ({
    params: { casinoId: casino.id, tableId: table.id },
    request: new Request(`http://localhost${CHEMIN_TABLE}`),
    context: undefined,
  }) as unknown as LoaderFunctionArgs;

const chemins = () => vi.mocked(request).mock.calls.map(([, chemin]) => chemin);

beforeEach(() => {
  vi.mocked(request).mockReset();
});

describe('loadTable', () => {
  it('déconnecté : aucun appel à la table ni au casino (pas de 401 dans la console)', async () => {
    back({ user: null });

    await loadTable(args());

    expect(chemins()).not.toContain(CHEMIN_TABLE);
    expect(chemins()).not.toContain(CHEMIN_CASINO);
  });

  it('déconnecté : seule la session est demandée', async () => {
    back({ user: null });

    await loadTable(args());

    expect(chemins()).toEqual(['/auth/session']);
  });

  it('connecté : charge la table et son casino', async () => {
    back({ user: joueur });

    const donnees = await loadTable(args());

    expect(chemins()).toContain(CHEMIN_TABLE);
    expect(chemins()).toContain(CHEMIN_CASINO);
    expect(donnees).toMatchObject({ table, casino });
  });

  it('n’appelle jamais GET /users/me', async () => {
    back({ user: null });
    await loadTable(args());
    back({ user: joueur });
    await loadTable(args());

    expect(chemins()).not.toContain('/users/me');
  });

  it('ADMIN : ne demande pas ses réservations (403), pas de réservation en attente', async () => {
    back({ user: { ...joueur, role: 'ADMIN' } });

    const donnees = await loadTable(args());

    expect(chemins()).not.toContain('/reservations');
    expect(donnees).toMatchObject({ table, casino, enAttente: null });
  });

  it('USER : demande ses réservations (reprise d’un paiement en attente)', async () => {
    back({ user: joueur });

    await loadTable(args());

    expect(chemins()).toContain('/reservations');
  });
});
