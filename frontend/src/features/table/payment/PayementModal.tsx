import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Elements, PaymentElement, useElements, useStripe} from '@stripe/react-stripe-js';
import { PAYMENT_CURRENCY } from "@transcendence/shared";
import { Bandes, Bouton, Notification } from "@/design-system";
import { Modale } from "@/design-system/composites/Modale";
import { LigneInfo } from "@/design-system/composites/LigneInfo";
import { formaterPrix, formaterHeure } from "@/lib/format";
import { apparenceStripe, stripePromise } from "@/lib/stripe";
import styles from './PayementModal.module.css';
import i18n from "@/lib/i18n";

//resultat de la preparation : de quoi payer ou un message d'erreur
export type Prep = | { ok: true; reservationId: string; clientSecret: string} | { ok: false; message: string};

type PayementModalProps = {
    casino: string;
    place: string;
    game: string;
    amount: number;
    expireAt: number | null;
    preparer: () => Promise<Prep>;
    onCancel: () => void;
    onPaid: (reservationId: string) => void;
};

//Elements donne acces a stripe a tout ce qui est a l'interieur
export function PayementModal(props: PayementModalProps) {
    return (
       <Elements
            stripe={stripePromise}
            options={{
                mode: 'payment',
                amount: props.amount,
                currency: PAYMENT_CURRENCY,
                appearance: apparenceStripe,
                locale: i18n.resolvedLanguage as 'fr' | 'en' | 'de',
            }}
        >
            <Contenu {...props}/>
       </Elements>
    )
}

function Contenu(props: PayementModalProps) {
    const { casino, place, game, amount, preparer ,expireAt, onCancel, onPaid } = props;
    const { t } = useTranslation();
    const stripe = useStripe();
    const elements = useElements();
    const [pret, setPret] = useState(false);
    const [envoi, setEnvoi] = useState(false);
    const [erreur, setErreur] = useState<string | null>(null);
    const price = formaterPrix(amount);

    //1 verifier la carte, 2 creer la resa (pending), 3 confirmer le paiement
    async function payer() {
        if (!stripe || !elements)
            return;
        setEnvoi(true);
        setErreur(null);

        const saisie = await elements.submit();
        if (saisie.error) {
            setErreur(saisie.error.message ?? t('table.paiement.erreur'));
            setEnvoi(false);
            return;
        }

        const prep = await preparer();
        if (!prep.ok) {
            setErreur(prep.message);
            setEnvoi(false);
            return;
        }

        //if_required : on reste sur la page sauf si la banque demande une verification
        const { error } = await stripe.confirmPayment({
            elements,
            clientSecret: prep.clientSecret,
            redirect: 'if_required',
            confirmParams: { return_url: `${window.location.origin}/reservations/${prep.reservationId}`},
        });
        if (error) {
            const err = error.type === 'card_error' || error.type === 'validation_error';
            setErreur(err && error.message ? error.message : t('table.paiement.erreur'));
            setEnvoi(false);
            return;
        }
        onPaid(prep.reservationId);
    }

    return (
        <Modale
            open
            onClose={onCancel}
            fermable={!envoi}
            title={t('table.paiement.titre')}
            beforeTitle={<Bandes variante="fine" />}
            actions={
                <>
                    <Bouton variante="secondaire" onClick={onCancel} disabled={envoi}>
                        {t('table.paiement.retour')}
                    </Bouton>
                    <Bouton variante="accent" onClick={() => void payer()} disabled={!pret || envoi}>
                        {t('table.paiement.payer', { montant: price })}
                    </Bouton>
                </>
            }
        >
            <dl className={styles.recap}>
                <LigneInfo libelle={t('table.paiement.casino')} valeur={casino} />
                <LigneInfo libelle={t('table.paiement.place')} valeur={place} />
                <LigneInfo libelle={t('table.paiement.blinds')} valeur={game} />
                <LigneInfo libelle={t('table.paiement.buyIn')} valeur={price} />
            </dl>

            <PaymentElement onReady={() => setPret(true)} />

            {erreur && <Notification variante="erreur">{erreur}</Notification>}

            <p className={`${styles.secondaire} typo-legende`}>{t('table.paiement.annulation')}</p>
           {expireAt !== null && (
                <p className={`${styles.secondaire} typo-legende`}>
                    {t('table.paiement.gardee', { heure: formaterHeure(new Date(expireAt))})}
                </p>
           )}
        </Modale>
    );
}