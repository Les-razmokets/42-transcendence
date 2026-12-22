import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { MyPayment, MyProfileWithMemberships } from '@transcendence/shared';
import { currentUserMock } from '@/lib/mocks/session';
import '@/lib/i18n';
import { ConfirmationPage } from './ConfirmationPage';
import { getMyPayment } from '../api';

// On remplace l'appel réseau : chaque test choisit ce que « renvoie le back »
vi.mock('../api', () => ({ getMyPayment: vi.fn() }));

// session : USER par defaut, un test peut passer en ADMIN
let utilisateur: MyProfileWithMemberships = currentUserMock;
vi.mock('@/lib/session/contexte', () => ({
  useSession: () => ({ user: utilisateur, load: false, connect: vi.fn(), disconnect: vi.fn() }),
}));

const ID = 'abcdef12-3456-7890-abcd-ef1234567890';

// Paiement de la réservation ID, réussi et confirmé par défaut
function paiement(
  status: MyPayment['status'] = 'SUCCEEDED',
  statutReservation: MyPayment['reservation']['status'] = 'CONFIRMED',
): MyPayment {
  return {
    id: 'pay-1',
    reservationId: ID,
    amount: 20000,
    status,
    createdAt: '2026-12-12T17:00:00.000Z',
    paidAt: null,
    refundedAt: null,
    reservation: {
      id: ID,
      arrivalAt: '2026-12-12T20:00:00.000Z',
      status: statutReservation,
      seat: {
        seatNumber: 3,
        table: { id: 'table-1', name: 'Table 1', casino: { id: 'casino-1', name: 'Casino du lac' } },
      },
    },
  };
}

function renderConfirmation(adresse = `/reservations/${ID}`) {
  return render(
    <MemoryRouter initialEntries={[adresse]}>
      <Routes>
        <Route path="/reservations/:reservationId" element={<ConfirmationPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(getMyPayment).mockReset();
  utilisateur = currentUserMock;
});

describe('ConfirmationPage', () => {
  it('affiche la réservation confirmée : casino, référence, place et buy-in', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([paiement()]);

    renderConfirmation();

    expect(await screen.findByText('À bientôt au Casino du lac')).toBeInTheDocument();
    expect(screen.getByText('Réf. FLR-ABCDEF12')).toBeInTheDocument();
    expect(screen.getByText('Table 1 · Place 3')).toBeInTheDocument();
    expect(screen.getByText('200 CHF')).toBeInTheDocument();
  });

  it('affiche l’échec sans appeler le back quand Stripe revient avec redirect_status=failed', () => {
    renderConfirmation(`/reservations/${ID}?redirect_status=failed`);

    expect(screen.getByText("Le paiement n'a pas abouti")).toBeInTheDocument();
    expect(getMyPayment).not.toHaveBeenCalled();
  });

  it('affiche « introuvable » si la réservation n’est pas dans mes paiements', async () => {
    vi.mocked(getMyPayment).mockResolvedValue([]);

    renderConfirmation();

    expect(await screen.findByText('Réservation introuvable')).toBeInTheDocument();
  });

  it('ADMIN : n’appelle pas le back (403) et affiche « introuvable »', () => {
    utilisateur = { ...currentUserMock, role: 'ADMIN' };

    renderConfirmation();

    expect(getMyPayment).not.toHaveBeenCalled();
    expect(screen.getByText('Réservation introuvable')).toBeInTheDocument();
  });

  it('affiche une erreur si le chargement échoue', async () => {
    vi.mocked(getMyPayment).mockRejectedValue(new Error('réseau'));

    renderConfirmation();

    expect(await screen.findByText('Impossible de charger ta réservation')).toBeInTheDocument();
  });

  describe('en attendant le webhook Stripe', () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('revérifie toutes les 2 s puis affiche la confirmation', async () => {
      vi.mocked(getMyPayment)
        .mockResolvedValueOnce([paiement('PENDING', 'PENDING_PAYMENT')])
        .mockResolvedValue([paiement()]);

      renderConfirmation();

      expect(await screen.findByText('Validation du paiement…')).toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(2000));

      expect(await screen.findByText('À bientôt au Casino du lac')).toBeInTheDocument();
      expect(getMyPayment).toHaveBeenCalledTimes(2);
    });

    it('abandonne après 15 essais et affiche « paiement en cours de validation »', async () => {
      vi.mocked(getMyPayment).mockResolvedValue([paiement('PENDING', 'PENDING_PAYMENT')]);

      renderConfirmation();

      await act(() => vi.advanceTimersByTimeAsync(15 * 2000));

      expect(await screen.findByText('Paiement en cours de validation')).toBeInTheDocument();
      expect(getMyPayment).toHaveBeenCalledTimes(15);
    });
  });
});
