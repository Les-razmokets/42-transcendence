import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MyPayment, MyProfileWithMemberships } from '@transcendence/shared';
import { currentUserMock } from '@/lib/mocks/session';
import { MemoryRouter, Route, Routes } from 'react-router';
import i18n from '@/lib/i18n';
import { ApiError } from '@/lib/api';
import { AccountPage } from './AccountPage';
import { cancelReservation, getMyPayment } from '../api';

// On remplace le back : chaque test choisit ce que renvoient « mes paiements » et l'annulation
vi.mock('../api', () => ({ getMyPayment: vi.fn(), cancelReservation: vi.fn() }));

// session : USER par defaut, un test peut passer en ADMIN
let utilisateur: MyProfileWithMemberships = currentUserMock;
vi.mock('@/lib/session/contexte', () => ({
  useSession: () => ({ user: utilisateur, load: false, connect: vi.fn(), disconnect: vi.fn() }),
}));

// jsdom ne connait pas showModal() / close() de <dialog> : on les imite, comme dans Modale.test.tsx
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close = function () {
  if (!this.hasAttribute('open'))
    return;
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
};

// Les dates sont construites en heure LOCALE : « 20:00 » s'affiche 20:00 quel que soit
// le fuseau de la machine (laptop en Europe/Zurich ou CI en UTC).
// « Maintenant » est figé au dimanche 10 janvier 2027 à midi.
const MAINTENANT = new Date(2027, 0, 10, 12, 0);
const SAMEDI_16_JANV_20H = new Date(2027, 0, 16, 20, 0);
const VENDREDI_22_JANV_19H = new Date(2027, 0, 22, 19, 0);
const SAMEDI_2_JANV_21H = new Date(2027, 0, 2, 21, 0);
const LUNDI_4_JANV_18H = new Date(2027, 0, 4, 18, 0);

type Options = {
  id?: string;
  arrivee?: Date;
  casino?: string;
  table?: string;
  place?: number;
  montant?: number;
  paiement?: MyPayment['status'];
  reservation?: MyPayment['reservation']['status'];
  cree?: Date;
};

// Un paiement réussi pour une réservation confirmée, à venir par défaut
function paiement(o: Options = {}): MyPayment {
  const id = o.id ?? 'abcdef12-3456-7890-abcd-ef1234567890';
  return {
    id: `pay-${id}`,
    reservationId: id,
    amount: o.montant ?? 20000,
    status: o.paiement ?? 'SUCCEEDED',
    createdAt: (o.cree ?? MAINTENANT).toISOString(),
    paidAt: MAINTENANT.toISOString(),
    refundedAt: null,
    reservation: {
      id,
      arrivalAt: (o.arrivee ?? SAMEDI_16_JANV_20H).toISOString(),
      status: o.reservation ?? 'CONFIRMED',
      seat: {
        seatNumber: o.place ?? 3,
        table: { id: 'table-1', name: o.table ?? 'Table 1', casino: { id: 'casino-1', name: o.casino ?? 'Casino du lac' } },
      },
    },
  };
}

// la page a besoin d'un routeur (bouton « Reprendre le paiement » -> page de la table)
function afficher() {
  return render(
    <MemoryRouter initialEntries={['/account']}>
      <Routes>
        <Route path="/account" element={<AccountPage />} />
        <Route path="/casinos/:casinoId/tables/:tableId" element={<p>Page de la table</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

function cartes() {
  return screen.getAllByRole('article');
}

function onglet(nom: string) {
  return screen.getByRole('tab', { name: nom });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(MAINTENANT);
  vi.mocked(getMyPayment).mockReset();
  vi.mocked(cancelReservation).mockReset();
  utilisateur = currentUserMock;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('AccountPage : chargement', () => {
  it('affiche le titre et un message de chargement tant que le back n’a pas répondu', () => {
    vi.mocked(getMyPayment).mockReturnValue(new Promise(() => {}));

    afficher();

    expect(screen.getByRole('heading', { level: 1, name: 'Mes réservations' })).toBeInTheDocument();
    expect(screen.getByText('Chargement de tes réservations…')).toBeInTheDocument();
  });

  it('affiche une erreur si le chargement échoue, sans message « vide » trompeur', async () => {
    vi.mocked(getMyPayment).mockRejectedValue(new Error('réseau'));

    afficher();

    expect(await screen.findByText('Impossible de charger tes réservations, réessaie plus tard.')).toBeInTheDocument();
    expect(screen.queryByText('Chargement de tes réservations…')).not.toBeInTheDocument();
    expect(screen.queryByText('Aucune réservation à venir.')).not.toBeInTheDocument();
  });

  it('ADMIN : n’appelle pas le back (403) et affiche la liste vide, pas un chargement sans fin', () => {
    utilisateur = { ...currentUserMock, role: 'ADMIN' };

    afficher();

    expect(getMyPayment).not.toHaveBeenCalled();
    expect(screen.getByText('Aucune réservation à venir.')).toBeInTheDocument();
    expect(screen.queryByText('Chargement de tes réservations…')).not.toBeInTheDocument();
  });
});

describe('AccountPage : onglets', () => {
  it('ouvre l’onglet « À venir » par défaut', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([]);

    afficher();

    await screen.findByText('Aucune réservation à venir.');
    expect(onglet('À venir')).toHaveAttribute('aria-selected', 'true');
    expect(onglet('Passées')).toHaveAttribute('aria-selected', 'false');
  });

  it('affiche un message propre à chaque onglet quand il est vide', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([]);

    afficher();

    expect(await screen.findByText('Aucune réservation à venir.')).toBeInTheDocument();
    await userEvent.click(onglet('Passées'));
    expect(screen.getByText('Aucune réservation passée.')).toBeInTheDocument();
    expect(onglet('Passées')).toHaveAttribute('aria-selected', 'true');
  });
});

describe('AccountPage : réservations à venir', () => {
  it('affiche le casino, la date et l’heure, la table et la place, et le buy-in payé', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([paiement()]);

    afficher();

    await screen.findByText('Casino du lac');
    const carte = within(cartes()[0]);
    expect(carte.getByText('Sam. 16 janv. · 20:00')).toBeInTheDocument();
    expect(carte.getByText('Table 1 · Place 3')).toBeInTheDocument();
    expect(carte.getByText('Buy-in payé : 200 CHF')).toBeInTheDocument();
  });

  it('trie de la plus proche à la plus lointaine', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([
      paiement({ id: 'loin', arrivee: VENDREDI_22_JANV_19H, casino: 'Casino loin' }),
      paiement({ id: 'proche', arrivee: SAMEDI_16_JANV_20H, casino: 'Casino proche' }),
    ]);

    afficher();

    await screen.findByText('Casino proche');
    const [premiere, seconde] = cartes();
    expect(premiere).toHaveTextContent('Casino proche');
    expect(seconde).toHaveTextContent('Casino loin');
  });

  it('ne montre ni les réservations passées ni les paiements non aboutis', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([
      paiement({ id: 'ok', casino: 'Casino payé' }),
      paiement({ id: 'passee', arrivee: SAMEDI_2_JANV_21H, casino: 'Casino passé' }),
      paiement({ id: 'attente', paiement: 'PENDING', casino: 'Casino en attente' }),
      paiement({ id: 'echec', paiement: 'FAILED', casino: 'Casino échoué' }),
    ]);

    afficher();

    await screen.findByText('Casino payé');
    expect(cartes()).toHaveLength(1);
    expect(screen.queryByText('Casino passé')).not.toBeInTheDocument();
    expect(screen.queryByText('Casino en attente')).not.toBeInTheDocument();
    expect(screen.queryByText('Casino échoué')).not.toBeInTheDocument();
  });

  it('propose d’afficher le QR code et d’annuler', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([paiement()]);

    afficher();

    await screen.findByText('Casino du lac');
    const carte = within(cartes()[0]);
    expect(carte.getByRole('button', { name: 'Afficher le QR' })).toBeInTheDocument();
    expect(carte.getByRole('button', { name: 'Annuler' })).toBeInTheDocument();
  });

  it('pour un joueur déjà assis (SEATED) : propose le QR code mais plus l’annulation', async () => {
    // arrivé à 11h, « maintenant » est midi : l'heure est passée mais il est à table
    vi.mocked(getMyPayment).mockResolvedValue([
      paiement({ reservation: 'SEATED', arrivee: new Date(2027, 0, 10, 11, 0) }),
    ]);

    afficher();

    await screen.findByText('Casino du lac');
    expect(onglet('À venir')).toHaveAttribute('aria-selected', 'true');
    const carte = within(cartes()[0]);
    expect(carte.getByRole('button', { name: 'Afficher le QR' })).toBeInTheDocument();
    expect(carte.queryByRole('button', { name: 'Annuler' })).not.toBeInTheDocument();
  });
});

describe('AccountPage : paiement en attente', () => {
  const IL_Y_A_5_MIN = new Date(2027, 0, 10, 11, 55);
  const IL_Y_A_16_MIN = new Date(2027, 0, 10, 11, 44);

  it('affiche dans « À venir » une place gardée en attente de paiement, avec la fin du délai', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([
      paiement({ id: 'attente', reservation: 'PENDING_PAYMENT', paiement: 'FAILED', cree: IL_Y_A_5_MIN, casino: 'Casino en attente' }),
    ]);

    afficher();

    const carte = within(await screen.findByRole('article'));
    expect(carte.getByText('Casino en attente')).toBeInTheDocument();
    expect(carte.getByText("Paiement en attente : 200 CHF · place gardée jusqu'à 12:10")).toBeInTheDocument();
  });

  it('ne propose ni QR code ni annulation, seulement de reprendre le paiement', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([
      paiement({ id: 'attente', reservation: 'PENDING_PAYMENT', paiement: 'PENDING', cree: IL_Y_A_5_MIN }),
    ]);

    afficher();

    const carte = within(await screen.findByRole('article'));
    expect(carte.getByRole('button', { name: 'Reprendre le paiement' })).toBeInTheDocument();
    expect(carte.queryByRole('button', { name: 'Afficher le QR' })).not.toBeInTheDocument();
    expect(carte.queryByRole('button', { name: 'Annuler' })).not.toBeInTheDocument();
    expect(carte.queryByRole('img', { name: 'QR code de la réservation' })).not.toBeInTheDocument();
  });

  it('« Reprendre le paiement » ouvre la page de la table', async () => {
    vi.useRealTimers();
    const user = userEvent.setup();
    vi.mocked(getMyPayment).mockResolvedValue([
      paiement({ id: 'attente', reservation: 'PENDING_PAYMENT', paiement: 'FAILED', cree: new Date(Date.now() - 60_000) }),
    ]);

    afficher();

    await user.click(await screen.findByRole('button', { name: 'Reprendre le paiement' }));
    expect(await screen.findByText('Page de la table')).toBeInTheDocument();
  });

  it('ne montre plus la place une fois les 15 minutes passées', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([
      paiement({ id: 'expiree', reservation: 'PENDING_PAYMENT', paiement: 'FAILED', cree: IL_Y_A_16_MIN, casino: 'Casino expiré' }),
    ]);

    afficher();

    expect(await screen.findByText('Aucune réservation à venir.')).toBeInTheDocument();
    expect(screen.queryByText('Casino expiré')).not.toBeInTheDocument();
    await userEvent.click(onglet('Passées'));
    expect(screen.queryByText('Casino expiré')).not.toBeInTheDocument();
  });
});

describe('AccountPage : réservations passées', () => {
  it('affiche les réservations terminées et annulées, de la plus récente à la plus ancienne', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([
      paiement({ id: 'ancienne', arrivee: SAMEDI_2_JANV_21H, casino: 'Casino ancien' }),
      paiement({ id: 'recente', arrivee: LUNDI_4_JANV_18H, casino: 'Casino récent' }),
      paiement({ id: 'annulee', paiement: 'REFUNDED', reservation: 'CANCELLED', casino: 'Casino annulé' }),
      paiement({ id: 'avenir', casino: 'Casino à venir' }),
    ]);

    afficher();
    await screen.findByText('Casino à venir');
    await userEvent.click(onglet('Passées'));

    // l'annulée garde sa date d'arrivée (16 janv.), elle est donc la plus « récente »
    const textes = cartes().map((c) => c.textContent);
    expect(textes).toHaveLength(3);
    expect(textes[0]).toContain('Casino annulé');
    expect(textes[1]).toContain('Casino récent');
    expect(textes[2]).toContain('Casino ancien');
    expect(screen.queryByText('Casino à venir')).not.toBeInTheDocument();
  });

  it('indique le montant remboursé pour une réservation annulée', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([
      paiement({ paiement: 'REFUNDED', reservation: 'CANCELLED' }),
    ]);

    afficher();
    await userEvent.click(onglet('Passées'));

    expect(await screen.findByText('Remboursé : 200 CHF')).toBeInTheDocument();
  });

  it('ne propose ni QR code ni annulation pour une réservation passée', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([paiement({ arrivee: SAMEDI_2_JANV_21H })]);

    afficher();
    await screen.findByText('Aucune réservation à venir.');
    await userEvent.click(onglet('Passées'));

    const carte = within(cartes()[0]);
    expect(carte.queryByRole('button', { name: 'Afficher le QR' })).not.toBeInTheDocument();
    expect(carte.queryByRole('button', { name: 'Annuler' })).not.toBeInTheDocument();
  });
});

describe('AccountPage : QR code', () => {
  it('ouvre une fenêtre avec le QR code et la référence de la réservation', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([paiement()]);

    afficher();
    await userEvent.click(await screen.findByRole('button', { name: 'Afficher le QR' }));

    const fenetre = within(screen.getByRole('dialog'));
    expect(fenetre.getByRole('heading', { name: 'Ta réservation' })).toBeInTheDocument();
    expect(fenetre.getByRole('img', { name: 'QR code de la réservation' })).toBeInTheDocument();
    expect(fenetre.getByText('FLR-ABCDEF12')).toBeInTheDocument();
  });

  it('se ferme avec « Fermer »', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([paiement()]);

    afficher();
    await userEvent.click(await screen.findByRole('button', { name: 'Afficher le QR' }));
    await userEvent.click(screen.getByRole('button', { name: 'Fermer' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('AccountPage : annulation', () => {
  async function ouvrirAnnulation() {
    afficher();
    await userEvent.click(await screen.findByRole('button', { name: 'Annuler' }));
    return within(screen.getByRole('dialog'));
  }

  it('demande confirmation en rappelant le montant remboursé', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([paiement()]);

    const fenetre = await ouvrirAnnulation();

    expect(fenetre.getByRole('heading', { name: 'Annuler la réservation ?' })).toBeInTheDocument();
    expect(fenetre.getByText(/Ton buy-in de 200 CHF te sera remboursé intégralement/)).toBeInTheDocument();
    expect(cancelReservation).not.toHaveBeenCalled();
  });

  it('n’annule rien si on choisit de garder la réservation', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([paiement()]);

    const fenetre = await ouvrirAnnulation();
    await userEvent.click(fenetre.getByRole('button', { name: 'Garder ma réservation' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(cancelReservation).not.toHaveBeenCalled();
    expect(screen.getByText('Casino du lac')).toBeInTheDocument();
  });

  it('annule, confirme le remboursement et recharge la liste', async () => {
    const reservation = paiement();
    vi.mocked(getMyPayment)
      .mockResolvedValueOnce([reservation])
      .mockResolvedValueOnce([{ ...reservation, status: 'REFUNDED', reservation: { ...reservation.reservation, status: 'CANCELLED' } }]);
    vi.mocked(cancelReservation).mockResolvedValue({} as never);

    const fenetre = await ouvrirAnnulation();
    await userEvent.click(fenetre.getByRole('button', { name: "Confirmer l'annulation" }));

    expect(cancelReservation).toHaveBeenCalledWith(reservation.reservation.id);
    expect(await screen.findByText('Réservation annulée. Le remboursement de 200 CHF est en cours.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('Aucune réservation à venir.')).toBeInTheDocument();
    expect(getMyPayment).toHaveBeenCalledTimes(2);
  });

  it('explique que la réservation ne peut plus être annulée si le back refuse (409)', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([paiement()]);
    vi.mocked(cancelReservation).mockRejectedValue(new ApiError(409, 'conflit'));

    const fenetre = await ouvrirAnnulation();
    await userEvent.click(fenetre.getByRole('button', { name: "Confirmer l'annulation" }));

    expect(await fenetre.findByText(/Cette réservation ne peut plus être annulée/)).toBeInTheDocument();
    expect(screen.queryByText(/Réservation annulée/)).not.toBeInTheDocument();
  });

  it('affiche une erreur générique si l’annulation échoue pour une autre raison', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([paiement()]);
    vi.mocked(cancelReservation).mockRejectedValue(new ApiError(500, 'panne'));

    const fenetre = await ouvrirAnnulation();
    await userEvent.click(fenetre.getByRole('button', { name: "Confirmer l'annulation" }));

    expect(await fenetre.findByText('L\'annulation a échoué, réessaie plus tard.')).toBeInTheDocument();
  });
});

describe('AccountPage : langue des dates et des montants', () => {
  it.each([
    { langue: 'fr', date: 'Sam. 16 janv. · 20:00', place: 'Table 1 · Place 3', buyIn: 'Buy-in payé : 200 CHF' },
    { langue: 'en', date: 'Sat, 16 Jan · 20:00', place: 'Table 1 · Seat 3', buyIn: 'Buy-in paid: CHF 200' },
    { langue: 'de', date: 'Sa., 16. Jan. · 20:00', place: 'Table 1 · Platz 3', buyIn: 'Bezahlter Buy-in: CHF 200' },
  ])('affiche la réservation en $langue', async ({ langue, date, place, buyIn }) => {
    await i18n.changeLanguage(langue);
    vi.mocked(getMyPayment).mockResolvedValue([paiement()]);

    afficher();

    await screen.findByText('Casino du lac');
    const carte = within(cartes()[0]);
    expect(carte.getByText(date)).toBeInTheDocument();
    expect(carte.getByText(place)).toBeInTheDocument();
    expect(carte.getByText(buyIn)).toBeInTheDocument();
  });

  it('met à jour la date et le montant quand on change de langue sur la page ouverte', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([paiement()]);

    afficher();
    expect(await screen.findByText('Sam. 16 janv. · 20:00')).toBeInTheDocument();

    await act(() => i18n.changeLanguage('en'));

    expect(screen.getByText('Sat, 16 Jan · 20:00')).toBeInTheDocument();
    expect(screen.getByText('Buy-in paid: CHF 200')).toBeInTheDocument();
    expect(screen.queryByText('Sam. 16 janv. · 20:00')).not.toBeInTheDocument();
  });
});
