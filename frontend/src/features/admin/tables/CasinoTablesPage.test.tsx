import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import '@/lib/i18n';
import { ApiError } from '@/lib/api';
import { formaterPrix } from '@/lib/format';
import type { MyProfileWithMemberships, Table } from '@transcendence/shared';
import { WS_EVENTS } from '@transcendence/shared';
import { currentUserMock } from '@/lib/mocks/session';
import { CasinoTablesPage } from './CasinoTablesPage';
import { createTable, getTables, updateTableState } from './api';
import { roomStaff } from '../useStaffRoom';

vi.mock('./api', () => ({
  getTables: vi.fn(),
  createTable: vi.fn(),
  updateTableState: vi.fn(),
}));

// faux utilisateur connecte, modifiable test par test
let utilisateur: MyProfileWithMemberships = currentUserMock;
vi.mock('@/lib/session/contexte', () => ({
  useSession: () => ({ user: utilisateur, load: false, connect: vi.fn(), disconnect: vi.fn() }),
}));

// fausse socket : on retient les fonctions posees avec on(), pour pouvoir les declencher
const ecouteurs = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>());
vi.mock('@/lib/socket', () => ({
  socket: {
    on: vi.fn((nom: string, f: (...args: unknown[]) => void) => { ecouteurs.set(nom, f); }),
    off: vi.fn((nom: string) => { ecouteurs.delete(nom); }),
  },
}));

// comme si le serveur envoyait cet evenement
async function recevoir(nom: string, ...args: unknown[]) {
  await act(async () => { ecouteurs.get(nom)?.(...args); });
}

// jsdom ne connait pas showModal() / close() de <dialog> : on les imite,
// comme dans Modale.test.tsx
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close = function () {
  if (!this.hasAttribute('open'))
    return;
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
};

// fabrique une table, en ne precisant que ce qui change
function table(partiel: Partial<Table>): Table {
  return {
    id: 't1',
    casinoId: 'casino-1',
    name: 'Table 1',
    variant: 'TEXAS_HOLDEM',
    smallBlind: 1,
    bigBlind: 2,
    maxSeats: 3,
    status: 'OPEN',
    moneyOnTable: 450000,
    seats: [
      { id: 's1', seatNumber: 1, status: 'FREE', reserved: false },
      { id: 's2', seatNumber: 2, status: 'OCCUPIED', reserved: false },
      { id: 's3', seatNumber: 3, status: 'FREE', reserved: false },
    ],
    ...partiel,
  };
}

// currentUserMock: OWNER de casino-1, FLOOR de casino-2
const tables: Table[] = [
  table({}),
  table({
    id: 't2',
    name: 'Table 2',
    status: 'PAUSED',
    moneyOnTable: 0,
    seats: [
      { id: 's4', seatNumber: 1, status: 'FREE', reserved: false },
      { id: 's5', seatNumber: 2, status: 'FREE', reserved: false },
    ],
  }),
];

function renderPage(casinoId = 'casino-1') {
  return render(
    <MemoryRouter initialEntries={[`/admin/casinos/${casinoId}`]}>
      <Routes>
        <Route path="/admin/casinos/:casinoId" element={<CasinoTablesPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('CasinoTablesPage', () => {
  beforeEach(() => {
    vi.mocked(getTables).mockReset().mockResolvedValue(tables);
    vi.mocked(createTable).mockReset();
    vi.mocked(updateTableState).mockReset();
    utilisateur = currentUserMock;
  });

  it('affiche les tables, leur etat et le lien Gerer', async () => {
    renderPage();

    expect(await screen.findByText('Table 1')).toBeInTheDocument();
    expect(screen.getByText('Table 2')).toBeInTheDocument();
    expect(screen.getByText('Ouverte')).toBeInTheDocument();
    expect(screen.getByText('En pause')).toBeInTheDocument();
    expect(screen.getByText('2/3 libres')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Gérer Table 1' }))
      .toHaveAttribute('href', '/admin/casinos/casino-1/tables/t1');
    expect(getTables).toHaveBeenCalledWith('casino-1');
  });

  it('resume ne compte que les tables ouvertes', async () => {
    renderPage();
    await screen.findByText('Table 1');

    expect(screen.getByText('1 / 2')).toBeInTheDocument();   // tables ouvertes
    expect(screen.getByText('2 / 3')).toBeInTheDocument();   // places libres (Table 1 seulement)
	const montant = formaterPrix(450000).replace(/\s+/g, ' ');
	expect(screen.getAllByText(montant).length).toBeGreaterThan(0);
  });

  it('affiche un message quand le casino n a aucune table', async () => {
    vi.mocked(getTables).mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText("Aucune table pour l'instant.")).toBeInTheDocument();
    expect(screen.queryByText('0 / 0')).not.toBeInTheDocument();
  });

  it('affiche une erreur si le chargement echoue', async () => {
    vi.mocked(getTables).mockRejectedValue(new ApiError(500, 'boom'));
    renderPage();

    expect(await screen.findByText('Impossible de charger les tables.')).toBeInTheDocument();
  });

  it('met une table en pause', async () => {
    vi.mocked(updateTableState).mockResolvedValue({ ...tables[0], status: 'PAUSED' });
    renderPage();
    await screen.findByText('Table 1');

    await userEvent.click(screen.getByRole('button', { name: 'Mettre en pause Table 1' }));

    expect(updateTableState).toHaveBeenCalledWith('casino-1', 't1', { status: 'PAUSED' });
    expect(await screen.findByRole('button', { name: 'Ouvrir Table 1' })).toBeInTheDocument();
  });

  it('recharge la liste si la table a ete supprimee ailleurs (404)', async () => {
    vi.mocked(updateTableState).mockRejectedValue(new ApiError(404, 'Not Found'));
    renderPage();
    await screen.findByText('Table 1');

    // sur le serveur, Table 1 n'existe plus
    vi.mocked(getTables).mockResolvedValue([tables[1]]);

    await userEvent.click(screen.getByRole('button', { name: 'Mettre en pause Table 1' }));

    expect(
      await screen.findByText("Cette table n'existe plus. Les informations ont été mises à jour."),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Table 1')).not.toBeInTheDocument());
    expect(getTables).toHaveBeenCalledTimes(2);
  });

  it('un FLOOR peut mettre en pause mais pas creer de table', async () => {
    renderPage('casino-2');
    await screen.findByText('Table 1');

    expect(screen.queryByRole('button', { name: '+ Nouvelle table' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mettre en pause Table 1' })).toBeInTheDocument();
  });

  it('un OWNER cree une table, blinds converties en francs', async () => {
    vi.mocked(createTable).mockResolvedValue(table({ id: 't3', name: 'Bistro', maxSeats: 6 }));
    renderPage();
    await screen.findByText('Table 1');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '+ Nouvelle table' }));
    await user.type(screen.getByLabelText('Nom'), 'Bistro');
    await user.type(screen.getByLabelText('Petite blinde (CHF)'), '1');
    await user.type(screen.getByLabelText('Grosse blinde (CHF)'), '2');
    await user.clear(screen.getByLabelText('Nombre de places'));
    await user.type(screen.getByLabelText('Nombre de places'), '6');
    await user.click(screen.getByRole('button', { name: 'Créer la table' }));

    expect(createTable).toHaveBeenCalledWith('casino-1', {
      name: 'Bistro',
      variant: 'TEXAS_HOLDEM',
      smallBlind: 1,
      bigBlind: 2,
      maxSeats: 6,
    });
    expect(await screen.findByText('Bistro')).toBeInTheDocument();
  });

  it("n'envoie rien si le formulaire est vide", async () => {
    renderPage();
    await screen.findByText('Table 1');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '+ Nouvelle table' }));
    await user.click(screen.getByRole('button', { name: 'Créer la table' }));

    expect(screen.getByText('Indique un nom.')).toBeInTheDocument();
    expect(screen.getAllByText('Montant invalide (un nombre entier de francs, au moins 1).'))
      .toHaveLength(2);
    expect(createTable).not.toHaveBeenCalled();
  });

  it('limite les places a 8 en Omaha', async () => {
    renderPage();
    await screen.findByText('Table 1');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '+ Nouvelle table' }));
    await user.type(screen.getByLabelText('Nom'), 'Omaha');
    await user.type(screen.getByLabelText('Petite blinde (CHF)'), '1');
    await user.type(screen.getByLabelText('Grosse blinde (CHF)'), '2');
    await user.click(screen.getByLabelText('Omaha'));
    await user.click(screen.getByRole('button', { name: 'Créer la table' }));

    expect(screen.getByText('Entre 2 et 8 places.')).toBeInTheDocument();
    expect(createTable).not.toHaveBeenCalled();
  });


  describe('temps reel', () => {
    it('table:state remplace la table', async () => {
      renderPage();
      await screen.findByText('Table 1');

      await recevoir(WS_EVENTS.TABLE_STATE, table({ status: 'PAUSED' }));

      expect(await screen.findByRole('button', { name: 'Ouvrir Table 1' })).toBeInTheDocument();
    });

    it('table:state ajoute une table inconnue', async () => {
      renderPage();
      await screen.findByText('Table 1');

      await recevoir(WS_EVENTS.TABLE_STATE, table({ id: 't3', name: 'Table 3' }));

      expect(await screen.findByText('Table 3')).toBeInTheDocument();
    });

    // Le créateur reçoit sa table deux fois : réponse HTTP et table:state (il est
    // dans la room staff). L'ordre n'est pas garanti : une seule carte dans les deux cas.
    async function creerBistro(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole('button', { name: '+ Nouvelle table' }));
      await user.type(screen.getByLabelText('Nom'), 'Bistro');
      await user.type(screen.getByLabelText('Petite blinde (CHF)'), '1');
      await user.type(screen.getByLabelText('Grosse blinde (CHF)'), '2');
      await user.click(screen.getByRole('button', { name: 'Créer la table' }));
    }
    const bistro = table({ id: 't3', name: 'Bistro' });

    it('table creee : table:state AVANT la reponse HTTP, une seule carte', async () => {
      // l'evenement arrive pendant que la requete est en cours (deja dans l'act du clic)
      vi.mocked(createTable).mockImplementation(async () => {
        ecouteurs.get(WS_EVENTS.TABLE_STATE)?.(bistro);
        return bistro;
      });
      renderPage();
      await screen.findByText('Table 1');

      await creerBistro(userEvent.setup());

      await waitFor(() => expect(createTable).toHaveBeenCalledTimes(1));
      expect(await screen.findAllByText('Bistro')).toHaveLength(1);
      expect(screen.getAllByRole('link', { name: 'Gérer Bistro' })).toHaveLength(1);
    });

    it('table creee : table:state APRES la reponse HTTP, une seule carte', async () => {
      vi.mocked(createTable).mockResolvedValue(bistro);
      renderPage();
      await screen.findByText('Table 1');

      await creerBistro(userEvent.setup());
      await screen.findByText('Bistro');
      await recevoir(WS_EVENTS.TABLE_STATE, bistro);

      expect(screen.getAllByText('Bistro')).toHaveLength(1);
      expect(screen.getAllByRole('link', { name: 'Gérer Bistro' })).toHaveLength(1);
    });

    it("ignore une table d'un autre casino", async () => {
      renderPage();
      await screen.findByText('Table 1');

      await recevoir(WS_EVENTS.TABLE_STATE, table({ id: 't3', name: 'Table 3', casinoId: 'casino-2' }));

      expect(screen.queryByText('Table 3')).not.toBeInTheDocument();
    });

    it('table:removed retire la table', async () => {
      renderPage();
      await screen.findByText('Table 1');

      await recevoir(WS_EVENTS.TABLE_REMOVED, { tableId: 't1' });

      await waitFor(() => expect(screen.queryByText('Table 1')).not.toBeInTheDocument());
      expect(screen.getByText('Table 2')).toBeInTheDocument();
    });

    it('casino:day-reset recharge la liste', async () => {
      renderPage();
      await screen.findByText('Table 1');
      vi.mocked(getTables).mockResolvedValue([tables[1]]);

      await recevoir(WS_EVENTS.CASINO_DAY_RESET);

      await waitFor(() => expect(screen.queryByText('Table 1')).not.toBeInTheDocument());
      expect(getTables).toHaveBeenCalledTimes(2);
    });

    it("recharge la liste quand la room est rejointe, et affiche un echec", async () => {
		renderPage();
		await screen.findByText('Table 1');
		vi.mocked(getTables).mockRejectedValue(new ApiError(500, 'boom'));

		await act(async () => { roomStaff.dispatchEvent(new Event('rejointe')); });

		expect(await screen.findByText('Impossible de charger les tables.')).toBeInTheDocument();
		expect(screen.getByText('Table 1')).toBeInTheDocument();   // l'ancienne liste reste
	  });

	  it('ne recharge plus sur un simple connect (la room n est pas encore rejointe)', async () => {
		renderPage();
		await screen.findByText('Table 1');

		await recevoir('connect');

		expect(getTables).toHaveBeenCalledTimes(1);
	  });
  });
});
