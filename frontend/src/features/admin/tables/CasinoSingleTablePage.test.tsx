import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import '@/lib/i18n';
import { ApiError } from '@/lib/api';
import type { MyProfileWithMemberships, Table } from '@transcendence/shared';
import { currentUserMock } from '@/lib/mocks/session';
import { WS_EVENTS } from '@transcendence/shared';
import { CasinoSingleTablePage } from './CasinoSingleTablePage';
import { deleteTable, getTable, updateSeat, updateTable, updateTableState } from './api';
import { roomStaff } from '../useStaffRoom';

vi.mock('./api', () => ({
  getTable: vi.fn(),
  updateSeat: vi.fn(),
  updateTable: vi.fn(),
  updateTableState: vi.fn(),
  deleteTable: vi.fn(),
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

// jsdom ne connait pas showModal() / close() de <dialog> : on les imite
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close = function () {
  if (!this.hasAttribute('open'))
    return;
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
};

// une table de 3 places: 1 et 3 libres, 2 occupee
function table(partiel: Partial<Table> = {}): Table {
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
function renderPage(casinoId = 'casino-1') {
  return render(
    <MemoryRouter initialEntries={[`/admin/casinos/${casinoId}/tables/t1`]}>
      <Routes>
        <Route path="/admin/casinos/:casinoId/tables/:tableId" element={<CasinoSingleTablePage />} />
        <Route path="/admin/casinos/:casinoId" element={<p>Liste des tables</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('CasinoSingleTablePage', () => {
  beforeEach(() => {
    vi.mocked(getTable).mockReset().mockResolvedValue(table());
    vi.mocked(updateSeat).mockReset();
    vi.mocked(updateTable).mockReset();
    vi.mocked(updateTableState).mockReset();
    vi.mocked(deleteTable).mockReset();
    utilisateur = currentUserMock;
  });

  it('affiche la table, ses places et l argent en francs', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Table 1' })).toBeInTheDocument();
    expect(screen.getByText('Place 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Marquer la place 1 occupée' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Libérer la place 2' })).toBeInTheDocument();
    expect(screen.getByLabelText('Argent sur la table (CHF)')).toHaveValue('4500');
    expect(getTable).toHaveBeenCalledWith('casino-1', 't1');
  });

  it('affiche une erreur si la table ne peut pas etre chargee', async () => {
    vi.mocked(getTable).mockRejectedValue(new ApiError(404, 'Not Found'));
    renderPage();

    expect(await screen.findByText('Impossible de charger la table.')).toBeInTheDocument();
  });

  it('marque une place occupee (walk-in)', async () => {
    const apres = table();
    apres.seats[0] = { id: 's1', seatNumber: 1, status: 'OCCUPIED', reserved: false };
    vi.mocked(updateSeat).mockResolvedValue(apres);
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Marquer la place 1 occupée' }));

    expect(updateSeat).toHaveBeenCalledWith('casino-1', 't1', 1, 'OCCUPIED');
    expect(await screen.findByRole('button', { name: 'Libérer la place 1' })).toBeInTheDocument();
  });

  it('explique un refus du serveur sur une place (409) et recharge la table', async () => {
    vi.mocked(updateSeat).mockRejectedValue(new ApiError(409, 'Conflict'));
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Libérer la place 2' }));

    expect(await screen.findByText(/Impossible de changer cette place/)).toBeInTheDocument();
    await waitFor(() => expect(getTable).toHaveBeenCalledTimes(2));
  });

  it("table en pause: on ne peut asseoir personne, mais on peut liberer", async () => {
    vi.mocked(getTable).mockResolvedValue(table({ status: 'PAUSED' }));
    renderPage();

    expect(await screen.findByRole('button', { name: 'Marquer la place 1 occupée' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Libérer la place 2' })).toBeEnabled();
  });

  it("enregistre l'argent sur la table en centimes", async () => {
    vi.mocked(updateTableState).mockResolvedValue(table({ moneyOnTable: 5000 }));
    renderPage();

    const user = userEvent.setup();
    const champ = await screen.findByLabelText('Argent sur la table (CHF)');
    await user.clear(champ);
    await user.type(champ, '50');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));

    expect(updateTableState).toHaveBeenCalledWith('casino-1', 't1', { moneyOnTable: 5000 });
    expect(await screen.findByText('Argent sur la table mis à jour.')).toBeInTheDocument();
  });

  it("refuse un montant invalide sans appeler le serveur", async () => {
    renderPage();

    const user = userEvent.setup();
    const champ = await screen.findByLabelText('Argent sur la table (CHF)');
    await user.clear(champ);
    await user.type(champ, 'abc');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));

    expect(screen.getByText('Montant invalide (deux décimales au plus).')).toBeInTheDocument();
    expect(updateTableState).not.toHaveBeenCalled();
  });

  it('un FLOOR gere les places mais ne voit pas la configuration', async () => {
    renderPage('casino-2');

    expect(await screen.findByRole('button', { name: 'Marquer la place 1 occupée' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Modifier la table' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Supprimer la table' })).not.toBeInTheDocument();
  });

  it('modifie la table depuis un formulaire pre-rempli', async () => {
    vi.mocked(updateTable).mockResolvedValue(table({ name: 'Bistro' }));
    renderPage();

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Modifier la table' }));

    const fenetre = screen.getByRole('dialog');
    expect(within(fenetre).getByLabelText('Nom')).toHaveValue('Table 1');
    expect(within(fenetre).getByLabelText('Petite blinde (CHF)')).toHaveValue('1');

    await user.clear(within(fenetre).getByLabelText('Nom'));
    await user.type(within(fenetre).getByLabelText('Nom'), 'Bistro');
    await user.click(within(fenetre).getByRole('button', { name: 'Enregistrer' }));

    expect(updateTable).toHaveBeenCalledWith('casino-1', 't1', {
      name: 'Bistro',
      variant: 'TEXAS_HOLDEM',
      smallBlind: 1,
      bigBlind: 2,
      maxSeats: 3,
    });
    expect(await screen.findByRole('heading', { name: 'Bistro' })).toBeInTheDocument();
  });

  it('affiche dans le formulaire un refus de modification (409)', async () => {
    vi.mocked(updateTable).mockRejectedValue(new ApiError(409, 'Conflict'));
    renderPage();

    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Modifier la table' }));
    const fenetre = screen.getByRole('dialog');
    await user.click(within(fenetre).getByRole('button', { name: 'Enregistrer' }));

    expect(
      await within(fenetre).findByText('Impossible de retirer des places : certaines sont occupées ou réservées.'),
    ).toBeInTheDocument();
  });

  it('supprime la table apres confirmation et revient a la liste', async () => {
    vi.mocked(deleteTable).mockResolvedValue(undefined);
    renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Supprimer la table' }));
    const fenetre = screen.getByRole('dialog');
    expect(within(fenetre).getByText('Supprimer Table 1 ? Cette action est définitive.')).toBeInTheDocument();
    await user.click(within(fenetre).getByRole('button', { name: 'Supprimer' }));

    expect(deleteTable).toHaveBeenCalledWith('casino-1', 't1');
    expect(await screen.findByText('Liste des tables')).toBeInTheDocument();
  });

  it("ne supprime rien si on annule la confirmation", async () => {
    renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Supprimer la table' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Annuler' }));

    expect(deleteTable).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('explique un refus de suppression (409)', async () => {
    vi.mocked(deleteTable).mockRejectedValue(new ApiError(409, 'Conflict'));
    renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Supprimer la table' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer' }));

    expect(
      await screen.findByText('Impossible de supprimer la table : des places sont occupées ou réservées.'),
    ).toBeInTheDocument();
  });

  describe('temps reel', () => {
    it('table:state met a jour les places', async () => {
      renderPage();
      await screen.findByRole('heading', { name: 'Table 1' });
      const apres = table();
      apres.seats[0] = { id: 's1', seatNumber: 1, status: 'OCCUPIED', reserved: false };

      await recevoir(WS_EVENTS.TABLE_STATE, apres);

      expect(await screen.findByRole('button', { name: 'Libérer la place 1' })).toBeInTheDocument();
    });

    it("ignore l'etat d'une autre table", async () => {
      renderPage();
      await screen.findByRole('heading', { name: 'Table 1' });

      await recevoir(WS_EVENTS.TABLE_STATE, table({ id: 't2', status: 'PAUSED' }));

      expect(screen.getByText('Ouverte')).toBeInTheDocument();
      expect(screen.queryByText('En pause')).not.toBeInTheDocument();
    });

    it("met a jour le champ argent quand l'argent change", async () => {
      renderPage();
      const champ = await screen.findByLabelText('Argent sur la table (CHF)');

      await recevoir(WS_EVENTS.TABLE_STATE, table({ moneyOnTable: 5000 }));

      await waitFor(() => expect(champ).toHaveValue('50'));
    });

    it("garde la saisie en cours si seule une place change", async () => {
      renderPage();
      const user = userEvent.setup();
      const champ = await screen.findByLabelText('Argent sur la table (CHF)');
      await user.clear(champ);
      await user.type(champ, '12');
      const apres = table();
      apres.seats[0] = { id: 's1', seatNumber: 1, status: 'OCCUPIED', reserved: false };

      await recevoir(WS_EVENTS.TABLE_STATE, apres);

      expect(await screen.findByRole('button', { name: 'Libérer la place 1' })).toBeInTheDocument();
      expect(champ).toHaveValue('12');
    });

    it('table:removed cache la table et previent', async () => {
      renderPage();
      await screen.findByRole('heading', { name: 'Table 1' });

      await recevoir(WS_EVENTS.TABLE_REMOVED, { tableId: 't1' });

      expect(await screen.findByText('Cette table a été supprimée.')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Table 1' })).not.toBeInTheDocument();
    });

    it('casino:day-reset recharge la table', async () => {
      renderPage();
      await screen.findByRole('heading', { name: 'Table 1' });
      vi.mocked(getTable).mockResolvedValue(table({
        seats: [
          { id: 's1', seatNumber: 1, status: 'FREE', reserved: false },
          { id: 's2', seatNumber: 2, status: 'FREE', reserved: false },
          { id: 's3', seatNumber: 3, status: 'FREE', reserved: false },
        ],
      }));

      await recevoir(WS_EVENTS.CASINO_DAY_RESET);

      expect(await screen.findByRole('button', { name: 'Marquer la place 2 occupée' })).toBeInTheDocument();
    });

    it('quand la room est rejointe, une table disparue (404) est signalee', async () => {
		renderPage();
		await screen.findByRole('heading', { name: 'Table 1' });
		vi.mocked(getTable).mockRejectedValue(new ApiError(404, 'Not Found'));

		await act(async () => { roomStaff.dispatchEvent(new Event('rejointe')); });

		expect(await screen.findByText('Cette table a été supprimée.')).toBeInTheDocument();
	  });
  });
});
