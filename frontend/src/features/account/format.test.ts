import { describe, expect, it } from 'vitest';
import type { MyPayment } from '@transcendence/shared';
import { annulable, etatConfirmation, finAttente, infoTexte, referenceReservation, trierReservations } from './format';

// Paiement réussi et réservation confirmée ; chaque test ne change que ce qui l'intéresse
function paiement(
  modifs: Partial<Pick<MyPayment, 'id' | 'status' | 'amount' | 'createdAt'>> = {},
  reservation: Partial<Pick<MyPayment['reservation'], 'id' | 'status' | 'arrivalAt'>> = {},
): MyPayment {
  return {
    id: 'pay-1',
    reservationId: 'resa-1',
    amount: 20000,
    status: 'SUCCEEDED',
    createdAt: '2026-12-12T17:00:00.000Z',
    paidAt: '2026-12-12T17:01:00.000Z',
    refundedAt: null,
    ...modifs,
    reservation: {
      id: 'abcdef12-3456-7890-abcd-ef1234567890',
      arrivalAt: '2026-12-12T20:00:00.000Z',
      status: 'CONFIRMED',
      seat: {
        seatNumber: 3,
        table: { id: 'table-1', name: 'Table 1', casino: { id: 'casino-1', name: 'Casino du lac' } },
      },
      ...reservation,
    },
  };
}

describe('referenceReservation', () => {
  it('garde les 8 premiers caractères en majuscules, préfixés par FLR-', () => {
    expect(referenceReservation('abcdef12-3456-7890-abcd-ef1234567890')).toBe('FLR-ABCDEF12');
  });
});

describe('trierReservations', () => {
  const maintenant = new Date('2026-12-12T18:00:00.000Z');

  it('met une réservation confirmée future dans « à venir »', () => {
    const { aVenir, passees } = trierReservations([paiement()], maintenant);
    expect(aVenir).toHaveLength(1);
    expect(passees).toHaveLength(0);
  });

  it('met une réservation dont l’heure est passée dans « passées »', () => {
    const p = paiement({}, { arrivalAt: '2026-12-12T17:00:00.000Z' });
    expect(trierReservations([p], maintenant).passees).toEqual([p]);
  });

  it('garde une réservation confirmée dans « à venir » pendant les 30 min de retard tolérées', () => {
    const p = paiement({}, { arrivalAt: '2026-12-12T17:31:00.000Z' });
    const { aVenir, passees } = trierReservations([p], maintenant);
    expect(aVenir).toEqual([p]);
    expect(passees).toHaveLength(0);
  });

  it('met une réservation confirmée dans « passées » pile 30 min après l’heure d’arrivée', () => {
    const p = paiement({}, { arrivalAt: '2026-12-12T17:30:00.000Z' });
    expect(trierReservations([p], maintenant).passees).toEqual([p]);
  });

  it('met une réservation annulée et remboursée dans « passées »', () => {
    const p = paiement({ status: 'REFUNDED' }, { status: 'CANCELLED' });
    expect(trierReservations([p], maintenant).passees).toEqual([p]);
  });

  it('met une réservation SEATED future dans « à venir »', () => {
    const p = paiement({}, { status: 'SEATED' });
    const { aVenir, passees } = trierReservations([p], maintenant);
    expect(aVenir).toEqual([p]);
    expect(passees).toHaveLength(0);
  });

  it('garde une réservation SEATED dans « à venir » même si l’heure d’arrivée est passée : le joueur est à table', () => {
    const p = paiement({}, { status: 'SEATED', arrivalAt: '2026-12-12T17:00:00.000Z' });
    const { aVenir, passees } = trierReservations([p], maintenant);
    expect(aVenir).toEqual([p]);
    expect(passees).toHaveLength(0);
  });

  it('ignore les paiements jamais aboutis (PENDING, FAILED)', () => {
    const { aVenir, passees } = trierReservations(
      [paiement({ status: 'PENDING' }), paiement({ status: 'FAILED' })],
      maintenant,
    );
    expect(aVenir).toHaveLength(0);
    expect(passees).toHaveLength(0);
  });

  it('trie « à venir » de la plus proche à la plus lointaine, « passées » dans l’autre sens', () => {
    const tot = paiement({ id: 'tot' }, { arrivalAt: '2026-12-12T19:00:00.000Z' });
    const tard = paiement({ id: 'tard' }, { arrivalAt: '2026-12-12T22:00:00.000Z' });
    const hier = paiement({ id: 'hier' }, { arrivalAt: '2026-12-11T20:00:00.000Z' });
    const avantHier = paiement({ id: 'avantHier' }, { arrivalAt: '2026-12-10T20:00:00.000Z' });

    const { aVenir, passees } = trierReservations([tard, avantHier, tot, hier], maintenant);

    expect(aVenir.map((p) => p.id)).toEqual(['tot', 'tard']);
    expect(passees.map((p) => p.id)).toEqual(['hier', 'avantHier']);
  });
});

describe('annulable', () => {
  const maintenant = new Date('2026-12-12T18:00:00.000Z');

  it('autorise l’annulation d’une réservation confirmée avant l’heure d’arrivée', () => {
    expect(annulable(paiement(), maintenant)).toBe(true);
  });

  it('refuse une fois l’heure d’arrivée passée, même pendant les 30 min de retard', () => {
    expect(annulable(paiement({}, { arrivalAt: '2026-12-12T17:45:00.000Z' }), maintenant)).toBe(false);
  });

  it('refuse pile à l’heure d’arrivée', () => {
    expect(annulable(paiement({}, { arrivalAt: '2026-12-12T18:00:00.000Z' }), maintenant)).toBe(false);
  });

  it('refuse une réservation qui n’est pas CONFIRMED', () => {
    expect(annulable(paiement({}, { status: 'SEATED' }), maintenant)).toBe(false);
    expect(annulable(paiement({ status: 'REFUNDED' }, { status: 'CANCELLED' }), maintenant)).toBe(false);
  });
});

describe('etatConfirmation', () => {
  it('introuvable si aucun paiement ne correspond', () => {
    expect(etatConfirmation(undefined)).toBe('introuvable');
  });

  it('confirmée quand le paiement a réussi et la réservation est confirmée', () => {
    expect(etatConfirmation(paiement())).toBe('confirmee');
  });

  it('reste confirmée une fois le joueur assis ou parti', () => {
    expect(etatConfirmation(paiement({}, { status: 'SEATED' }))).toBe('confirmee');
    expect(etatConfirmation(paiement({}, { status: 'COMPLETED' }))).toBe('confirmee');
  });

  it('en cours tant que le webhook n’est pas passé', () => {
    expect(etatConfirmation(paiement({ status: 'PENDING' }, { status: 'PENDING_PAYMENT' }))).toBe('enCours');
    // Stripe a validé mais la réservation n'est pas encore passée en CONFIRMED
    expect(etatConfirmation(paiement({}, { status: 'PENDING_PAYMENT' }))).toBe('enCours');
  });

  it('échec si le paiement a échoué ou si la réservation a expiré', () => {
    expect(etatConfirmation(paiement({ status: 'FAILED' }, { status: 'PENDING_PAYMENT' }))).toBe('echec');
    expect(etatConfirmation(paiement({ status: 'PENDING' }, { status: 'EXPIRED' }))).toBe('echec');
  });

  it('annulée si la réservation a été annulée ou remboursée', () => {
    expect(etatConfirmation(paiement({ status: 'REFUNDED' }, { status: 'CANCELLED' }))).toBe('annulee');
    expect(etatConfirmation(paiement({}, { status: 'CANCELLED' }))).toBe('annulee');
  });
});

// paiement créé à 17:00 (UTC) : la place est gardée jusqu'à 17:15
describe('finAttente', () => {
  it('15 minutes après la création du paiement', () => {
    expect(finAttente(paiement()).toISOString()).toBe('2026-12-12T17:15:00.000Z');
  });
});

describe('trierReservations : paiement en attente', () => {
  const attente = (id: string) => paiement({ id, status: 'FAILED' }, { status: 'PENDING_PAYMENT' });

  it('dans « À venir » tant que la place est gardée', () => {
    const { aVenir, passees } = trierReservations([attente('a')], new Date('2026-12-12T17:10:00.000Z'));
    expect(aVenir.map((p) => p.id)).toEqual(['a']);
    expect(passees).toEqual([]);
  });

  it('nulle part une fois les 15 minutes passées', () => {
    const { aVenir, passees } = trierReservations([attente('a')], new Date('2026-12-12T17:15:00.000Z'));
    expect(aVenir).toEqual([]);
    expect(passees).toEqual([]);
  });
});

describe('infoTexte', () => {
  // arrivée prévue à 20:00 (UTC)
  const avant = new Date('2026-12-12T18:00:00.000Z');
  const retard29 = new Date('2026-12-12T20:29:00.000Z');
  const retard30 = new Date('2026-12-12T20:30:00.000Z');

  it('réservation en attente de paiement -> enAttente', () => {
    expect(infoTexte(paiement({ status: 'PENDING' }, { status: 'PENDING_PAYMENT' }), avant)).toBe('enAttente');
    expect(infoTexte(paiement({ status: 'FAILED' }, { status: 'PENDING_PAYMENT' }), avant)).toBe('enAttente');
  });

  it('Stripe a confirmé le remboursement -> rembourse', () => {
    expect(infoTexte(paiement({ status: 'REFUNDED' }, { status: 'CANCELLED' }), avant)).toBe('rembourse');
  });

  it.each(['CANCELLED', 'NO_SHOW', 'EXPIRED'] as const)(
    'réservation %s encore payée (remboursement pas arrivé) -> remboursementEnCours',
    (status) => {
      expect(infoTexte(paiement({}, { status }), avant)).toBe('remboursementEnCours');
    },
  );

  it.each(['CONFIRMED', 'SEATED', 'COMPLETED'] as const)('réservation %s payée -> paye', (status) => {
    expect(infoTexte(paiement({}, { status }), avant)).toBe('paye');
  });

  it('confirmée avec 30 min de retard : déjà absent, donc remboursement en cours', () => {
    expect(infoTexte(paiement(), retard29)).toBe('paye');
    expect(infoTexte(paiement(), retard30)).toBe('remboursementEnCours');
  });
});

