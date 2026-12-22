import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { MyProfileWithMemberships } from '@transcendence/shared';
import '@/lib/i18n';
import { ApiError, request } from '@/lib/api';
import { SessionContext, type Session } from '@/lib/session/contexte';
import { casino, tables } from '@/lib/mocks/lobby';
import { TablePage } from './TablePage';
import { loadTable } from './loader';

/*
 * Page d'une table, quand le chargement échoue (ticket « console propre » + 404) :
 *  - table ou casino introuvable (404 : supprimé, mauvais lien) -> une vraie page
 *    « introuvable » avec un lien vers le lobby, PAS « Impossible de charger » ;
 *  - toute autre erreur (500, réseau) -> le message « Impossible de charger »
 *    reste (on peut réessayer, la table existe peut-être).
 */

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  request: vi.fn(),
}));

// La scène 3D ne tourne pas dans jsdom, et la socket n'est pas le sujet ici
vi.mock('@/three', () => ({ SceneTable: () => null, chargerScene: () => Promise.resolve() }));
vi.mock('@/lib/socket', () => ({
  socket: { connected: false, on: vi.fn(), off: vi.fn(), emit: vi.fn() },
}));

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
const table = tables[0];
const CHEMIN_TABLE = `/casinos/${casino.id}/tables/${table.id}`;
const CHEMIN_CASINO = `/casinos/${casino.id}`;

// Le faux back : la session est valide, la table et le casino répondent ce que le test choisit
function back(reponses: { table?: unknown; casino?: unknown; reservations?: unknown }) {
  vi.mocked(request).mockImplementation(async (_methode: string, chemin: string) => {
    if (chemin === '/auth/session') return { user: joueur };
    if (chemin === '/reservations' && reponses.reservations !== undefined) return reponses.reservations;
    const reponse = chemin === CHEMIN_TABLE ? reponses.table : chemin === CHEMIN_CASINO ? reponses.casino : undefined;
    if (reponse instanceof Error) throw reponse;
    if (reponse !== undefined) return reponse;
    return [];
  });
}

function renderTable() {
  const session: Session = { user: joueur, load: false, sortieVolontaire: false, connect: vi.fn(), disconnect: vi.fn() };
  const router = createMemoryRouter(
    [
      { path: '/casinos/:casinoId/tables/:tableId', element: <TablePage />, loader: loadTable },
      { path: '/', element: <p>Lobby</p> },
    ],
    { initialEntries: [CHEMIN_TABLE] },
  );
  return render(
    <SessionContext.Provider value={session}>
      <RouterProvider router={router} />
    </SessionContext.Provider>,
  );
}

const lienVersLobby = () =>
  screen.queryAllByRole('link').some((lien) => lien.getAttribute('href') === '/');

beforeEach(() => {
  vi.mocked(request).mockReset();
});

describe('TablePage, chargement en échec', () => {
  it('table introuvable (404) : page « introuvable » avec un lien vers le lobby', async () => {
    back({ table: new ApiError(404, 'Not Found'), casino });
    renderTable();

    expect(await screen.findByText(/introuvable/i)).toBeInTheDocument();
    expect(lienVersLobby()).toBe(true);
  });

  it('table introuvable (404) : pas le message « Impossible de charger »', async () => {
    back({ table: new ApiError(404, 'Not Found'), casino });
    renderTable();

    await screen.findByText(/introuvable/i);
    expect(screen.queryByText(/Impossible de charger/)).toBeNull();
  });

  it('casino introuvable (404, casino supprimé) : même page « introuvable »', async () => {
    back({ table, casino: new ApiError(404, 'Not Found') });
    renderTable();

    expect(await screen.findByText(/introuvable/i)).toBeInTheDocument();
    expect(screen.queryByText(/Impossible de charger/)).toBeNull();
  });

  it('erreur serveur (500) : le message « Impossible de charger » reste, pas « introuvable »', async () => {
    back({ table: new ApiError(500, 'Internal Server Error'), casino });
    renderTable();

    expect(await screen.findByText(/Impossible de charger/)).toBeInTheDocument();
    expect(screen.queryByText(/introuvable/i)).toBeNull();
  });

  it('réseau coupé : le message « Impossible de charger » reste', async () => {
    back({ table: new TypeError('Failed to fetch'), casino });
    renderTable();

    expect(await screen.findByText(/Impossible de charger/)).toBeInTheDocument();
  });
});

describe('TablePage, réservation en attente de paiement', () => {
  // la place 5 est gardée pour MOI (paiement pas encore fait) : le back la marque réservée
  const tableAvecMaPlace = {
    ...table,
    seats: table.seats.map((s) => (s.id === 'seat-1-5' ? { ...s, reserved: true } : s)),
  };
  const maResa = {
    id: 'resa-1',
    userId: joueur.id,
    seatId: 'seat-1-5',
    createdAt: new Date().toISOString(),
    arrivalAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    updatedAt: new Date().toISOString(),
    seatedAt: null,
    leftAt: null,
    cancelledAt: null,
    status: 'PENDING_PAYMENT',
  };

  it('en revenant sur la table, ma place en attente est déjà choisie', async () => {
    back({ table: tableAvecMaPlace, casino, reservations: [maResa] });
    renderTable();

    expect(await screen.findByRole('button', { name: 'Confirmer la place 5' })).toBeInTheDocument();
    expect(screen.queryByText(/vient d'être prise/)).toBeNull();
  });

  it('une réservation en attente sur une AUTRE table ne choisit aucune place', async () => {
    back({ table, casino, reservations: [{ ...maResa, seatId: 'seat-autre-table' }] });
    renderTable();

    await screen.findByText(/Choisis ta place/);
    expect(screen.queryByRole('button', { name: /Confirmer la place/ })).toBeNull();
  });

  it('sans réservation en attente, aucune place n’est choisie', async () => {
    back({ table, casino, reservations: [] });
    renderTable();

    await screen.findByText(/Choisis ta place/);
    expect(screen.queryByRole('button', { name: /Confirmer la place/ })).toBeNull();
  });
});
