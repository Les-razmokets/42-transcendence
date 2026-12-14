import type { MyPayment, PaymentStatus, ReservationStatus } from "@transcendence/shared";

export type ResumeReservation = {
    id: string;
    casino: string;
    date: string;
    place: string;
    reference: string;
    montant: string;
}

export function referenceReservation(id: string): string {
    return `FLR-${id.slice(0, 8).toUpperCase()}`;
}

//paiement réussi
const PAYES: PaymentStatus[] = ['SUCCEEDED', 'REFUNDED'];


export function trierReservations(paiements: MyPayment[], maintenant: Date) {
    const aVenir: MyPayment[] = [];
    const passees: MyPayment[] = [];

    for (const p of paiements) {
        if (!PAYES.includes(p.status))
            continue;
        const futur = p.reservation.status === 'SEATED'
            || (p.reservation.status === 'CONFIRMED' && new Date(p.reservation.arrivalAt) > maintenant);
        if (futur)
            aVenir.push(p);
        else
            passees.push(p);
    }

    aVenir.sort((a, b) => a.reservation.arrivalAt.localeCompare(b.reservation.arrivalAt));
    passees.sort((a, b) => b.reservation.arrivalAt.localeCompare(a.reservation.arrivalAt));
    
    return {aVenir, passees};
}

//etat de la confirmation
export type EtatConfirmation = 'confirmee' | 'enCours' | 'echec' | 'annulee' | 'introuvable';

const RESERVATION_PAYEE: ReservationStatus[] = ['CONFIRMED', 'SEATED', 'COMPLETED', 'NO_SHOW'];

export function etatConfirmation(p: MyPayment | undefined): EtatConfirmation {
    if (!p)
        return 'introuvable';
    if (p.status === 'REFUNDED' || p.reservation.status === 'CANCELLED')
        return 'annulee';
    if (p.status === 'FAILED' || p.reservation.status === 'EXPIRED')
        return 'echec';
    if (p.status === 'SUCCEEDED' && RESERVATION_PAYEE.includes(p.reservation.status))
        return 'confirmee';
    return 'enCours';
}
