import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Elements, PaymentElement, useElements, useStripe} from '@stripe/react-stripe-js';
import { Bandes, Bouton, Notification } from "@/design-system";
import { Modale } from "@/design-system/composites/Modale";
import { LigneInfo } from "@/design-system/composites/LigneInfo";
import { formaterPrix, formaterHeure } from "@/lib/format";
import { apparenceStripe, stripePromise } from "@/lib/stripe";
import styles from './PayementModal.module.css';
import i18n from "@/lib/i18n";


type PayementModalProps = {
    clientSecret: string;
    returnUrl: string;
    casino: string;
    place: string;
    game: string;
    amount: number;
    expireAt: number;
    onCancel: () => void;
    onPaid: () => void;
};

export function PayementModal(props: PayementModalProps) {
    const { clientSecret, ...reste} = props;

    return (
        <Elements stripe={stripePromise} options={{ clientSecret, appearance: apparenceStripe, locale: i18n.resolvedLanguage as 'fr' | 'en' | 'de' }}>
            <Contenu {...reste}/>
        </Elements>
    )
}

function Contenu(props: Omit<PayementModalProps, 'clientSecret'>) {
    const { returnUrl, casino, place, game, amount, expireAt, onCancel, onPaid } = props;
    const { t } = useTranslation();
    const stripe = useStripe();
    const elements = useElements();
    const [pret, setPret] = useState(false);
    const [envoi, setEnvoi] = useState(false);
    const [erreur, setErreur] = useState<string | null>(null);
    const price = formaterPrix(amount);

    async function payer() {
        if (!stripe || !elements)
            return;
        setEnvoi(true);
        setErreur(null);
        const { error } = await stripe.confirmPayment({
            elements,
            redirect: 'if_required',
            confirmParams: { return_url: returnUrl },
        });
        if (error) {
            const lisible = error.type === 'card_error' || error.type === 'validation_error';
            setErreur(lisible && error.message ? error.message : t('table.paiement.erreur'));
            setEnvoi(false);
            return;
        }
        onPaid();
    }

    return (
        <Modale
            open
            onClose={onCancel}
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
            <p className={`${styles.secondaire} typo-legende`}>
                {t('table.paiement.gardee', { heure: formaterHeure(new Date(expireAt)) })}
            </p>
        </Modale>
    );
}