import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import '@/lib/i18n';
import { ApiError } from '@/lib/api';
import type { FloorReservation, MyProfileWithMemberships } from '@transcendence/shared';
import { WS_EVENTS } from '@transcendence/shared';
import { currentUserMock } from '@/lib/mocks/session';
import { CasinoReservationsPage } from './CasinoReservationsPage';
import { changerReservation, getReservations } from './api';
import { roomStaff } from '../useStaffRoom';

vi.mock('./api', () => ({
  getReservations: vi.fn(),
  changerReservation: vi.fn(),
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

// fabrique une reservation, en ne precisant que ce qui change
function reservation(
  id: string,
  pseudo: string,
  status: FloorReservation['status'],
  arrivalAt: string,
  seatNumber: number,
): FloorReservation {
  return {
    id,
    userId: `u-${pseudo}`,
    seatId: `s-${seatNumber}`,
    createdAt: '2026-12-07T10:00:00.000Z',
    updatedAt: '2026-12-07T10:00:00.000Z',
    arrivalAt,
    seatedAt: status === 'SEATED' ? arrivalAt : null,
    leftAt: null,
    cancelledAt: null,
    status,
    user: { pseudo },
    seat: { seatNumber, table: { id: 't2', name: 'Table 2' } },
  };
}

// il est 20h00 a Paris (19h00 UTC) le 7 decembre
const leo = reservation('r-leo', 'leo', 'CONFIRMED', '2026-12-07T18:30:00.000Z', 5);       // 19h30, passee
const nina = reservation('r-nina', 'nina', 'CONFIRMED', '2026-12-07T21:00:00.000Z', 6);    // 22h00
const mia = reservation('r-mia', 'mia', 'PENDING_PAYMENT', '2026-12-07T20:30:00.000Z', 7); // 21h30
const lucas = reservation('r-lucas', 'lucas', 'SEATED', '2026-12-07T17:00:00.000Z', 4);    // 18h00
const liste = [lucas, leo, mia, nina];

function renderPage(casinoId = 'casino-1') {
  return render(
    <MemoryRouter initialEntries={[`/admin/casinos/${casinoId}/reservations`]}>
      <Routes>
        <Route path="/admin/casinos/:casinoId/reservations" element={<CasinoReservationsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('CasinoReservationsPage', () => {
  beforeEach(() => {
    // on fige l'horloge (Date seulement: les vrais minuteurs restent, pour findBy et userEvent)
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T19:00:00Z'));

    vi.mocked(getReservations).mockReset().mockResolvedValue(liste);
    vi.mocked(changerReservation).mockReset();
    utilisateur = currentUserMock;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('affiche les reservations de la journee en cours', async () => {
    renderPage();

    expect(await screen.findByText('leo')).toBeInTheDocument();
    expect(getReservations).toHaveBeenCalledWith('casino-1', '2026-12-07');
    expect(screen.getByText('19:30')).toBeInTheDocument();
    expect(screen.getByText('Table 2 · Place 5')).toBeInTheDocument();
    expect(screen.getAllByText('Confirmée')).toHaveLength(2);
    expect(screen.getByText('En attente de paiement')).toBeInTheDocument();
    expect(screen.getByText('Installé')).toBeInTheDocument();
  });

  it('affiche un message quand il n y a aucune reservation', async () => {
    vi.mocked(getReservations).mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText('Aucune réservation pour ce jour.')).toBeInTheDocument();
  });

  it('affiche une erreur si le chargement echoue', async () => {
    vi.mocked(getReservations).mockRejectedValue(new ApiError(500, 'boom'));
    renderPage();

    expect(await screen.findByText('Impossible de charger les réservations. Nouvel essai dans une minute.')).toBeInTheDocument();
  });

  it('propose les bons boutons selon le statut et l heure', async () => {
    renderPage();
    await screen.findByText('leo');

    // confirmee, heure passee: installer et absent
    expect(screen.getByRole('button', { name: 'Installer leo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Marquer leo absent' })).toBeInTheDocument();
    // confirmee, heure pas encore atteinte: pas d'absent
    expect(screen.getByRole('button', { name: 'Installer nina' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Marquer nina absent' })).not.toBeInTheDocument();
    // installe: depart
    expect(screen.getByRole('button', { name: 'Enregistrer le départ de lucas' })).toBeInTheDocument();
    // en attente de paiement: aucun bouton
    expect(screen.queryByRole('button', { name: /mia/ })).not.toBeInTheDocument();
  });

  it('installe un joueur puis recharge la liste', async () => {
    vi.mocked(changerReservation).mockResolvedValue(leo);
    renderPage();
    await screen.findByText('leo');

    // sur le serveur, leo est maintenant installe
    vi.mocked(getReservations).mockResolvedValue([lucas, { ...leo, status: 'SEATED' }, mia, nina]);
    await userEvent.click(screen.getByRole('button', { name: 'Installer leo' }));

    expect(changerReservation).toHaveBeenCalledWith('casino-1', 'r-leo', 'seat');
    expect(await screen.findByRole('button', { name: 'Enregistrer le départ de leo' })).toBeInTheDocument();
    expect(getReservations).toHaveBeenCalledTimes(2);
  });

  it('enregistre un depart: la reservation disparait', async () => {
    vi.mocked(changerReservation).mockResolvedValue(lucas);
    renderPage();
    await screen.findByText('lucas');

    vi.mocked(getReservations).mockResolvedValue([leo, mia, nina]);
    await userEvent.click(screen.getByRole('button', { name: 'Enregistrer le départ de lucas' }));

    expect(changerReservation).toHaveBeenCalledWith('casino-1', 'r-lucas', 'leave');
    await waitFor(() => expect(screen.queryByText('lucas')).not.toBeInTheDocument());
  });

  it("n'envoie rien si on annule la confirmation d'absence", async () => {
    renderPage();
    await screen.findByText('leo');

    await userEvent.click(screen.getByRole('button', { name: 'Marquer leo absent' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Annuler' }));

    expect(changerReservation).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('marque un joueur absent apres confirmation', async () => {
    vi.mocked(changerReservation).mockResolvedValue(leo);
    renderPage();
    await screen.findByText('leo');

    vi.mocked(getReservations).mockResolvedValue([lucas, mia, nina]);
    await userEvent.click(screen.getByRole('button', { name: 'Marquer leo absent' }));
    const fenetre = screen.getByRole('dialog');
    expect(
      within(fenetre).getByText('Marquer leo absent ? Sa réservation sera annulée et remboursée.'),
    ).toBeInTheDocument();
    await userEvent.click(within(fenetre).getByRole('button', { name: 'Absent' }));

    expect(changerReservation).toHaveBeenCalledWith('casino-1', 'r-leo', 'no-show');
    await waitFor(() => expect(screen.queryByText('leo')).not.toBeInTheDocument());
  });

  it('affiche le message du conflit et recharge la liste (409)', async () => {
    vi.mocked(changerReservation).mockRejectedValue(new ApiError(409, 'Conflict'));
    renderPage();
    await screen.findByText('leo');

    await userEvent.click(screen.getByRole('button', { name: 'Installer leo' }));

    expect(await screen.findByText(/Impossible d'installer ce joueur/)).toBeInTheDocument();
    expect(getReservations).toHaveBeenCalledTimes(2);
  });

  it('charge un autre jour, sans bouton installer, puis revient a aujourd hui', async () => {
    renderPage();
    await screen.findByText('leo');

    fireEvent.change(screen.getByLabelText('Jour'), { target: { value: '2026-12-06' } });

    await waitFor(() => expect(getReservations).toHaveBeenLastCalledWith('casino-1', '2026-12-06'));
    await screen.findByText('leo');
    expect(screen.queryByRole('button', { name: 'Installer leo' })).not.toBeInTheDocument();
    // absent reste possible pour une reservation d'un jour passe
    expect(screen.getByRole('button', { name: 'Marquer leo absent' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: "Aujourd'hui" }));

    await waitFor(() => expect(getReservations).toHaveBeenLastCalledWith('casino-1', '2026-12-07'));
    expect(await screen.findByRole('button', { name: 'Installer leo' })).toBeInTheDocument();
  });
  it('bloque le changement de jour pendant une action', async () => {
    // une reponse qui n'arrive jamais: l'action reste en cours
    vi.mocked(changerReservation).mockReturnValue(new Promise(() => {}));
    renderPage();
    await screen.findByText('leo');

    await userEvent.click(screen.getByRole('button', { name: 'Installer leo' }));

    expect(screen.getByLabelText('Jour')).toBeDisabled();
    expect(screen.getByRole('button', { name: "Aujourd'hui" })).toBeDisabled();
  });

  it('previent si la liste ne peut pas etre rechargee apres une action', async () => {
    vi.mocked(changerReservation).mockResolvedValue(leo);
    renderPage();
    await screen.findByText('leo');

    vi.mocked(getReservations).mockRejectedValue(new ApiError(500, 'boom'));
    await userEvent.click(screen.getByRole('button', { name: 'Installer leo' }));

    expect(await screen.findByText('Impossible de charger les réservations. Nouvel essai dans une minute.')).toBeInTheDocument();
    // l'ancienne liste reste affichee
    expect(screen.getByText('leo')).toBeInTheDocument();
  });


  describe('temps reel', () => {
    it('casino:day-reset recharge la liste', async () => {
      renderPage();
      await screen.findByText('leo');
      vi.mocked(getReservations).mockResolvedValue([]);

      await recevoir(WS_EVENTS.CASINO_DAY_RESET);

      expect(await screen.findByText('Aucune réservation pour ce jour.')).toBeInTheDocument();
    });

    it("un changement de table du casino recharge la liste (apres un court delai)", async () => {
      renderPage();
      await screen.findByText('leo');

      await recevoir(WS_EVENTS.TABLE_STATE, { id: 't2', casinoId: 'casino-1' });

      await waitFor(() => expect(getReservations).toHaveBeenCalledTimes(2), { timeout: 3000 });
    });

    it('regroupe plusieurs changements en un seul rechargement', async () => {
      renderPage();
      await screen.findByText('leo');

      await recevoir(WS_EVENTS.TABLE_STATE, { id: 't1', casinoId: 'casino-1' });
      await recevoir(WS_EVENTS.TABLE_STATE, { id: 't2', casinoId: 'casino-1' });
      await recevoir(WS_EVENTS.TABLE_STATE, { id: 't3', casinoId: 'casino-1' });

      await waitFor(() => expect(getReservations).toHaveBeenCalledTimes(2), { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 200));
      expect(getReservations).toHaveBeenCalledTimes(2);   // 3 changements, 1 seul GET
    });

    it("ignore un changement de table d'un autre casino", async () => {
      renderPage();
      await screen.findByText('leo');

      await recevoir(WS_EVENTS.TABLE_STATE, { id: 't9', casinoId: 'casino-2' });

      expect(getReservations).toHaveBeenCalledTimes(1);
    });

    it('recharge la liste quand la room est rejointe', async () => {
      renderPage();
      await screen.findByText('leo');

      await act(async () => { roomStaff.dispatchEvent(new Event('rejointe')); });

      await waitFor(() => expect(getReservations).toHaveBeenCalledTimes(2));
    });
  });
});
