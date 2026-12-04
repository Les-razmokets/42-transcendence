import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bandes, Bouton, Filtre } from "@/design-system";
import { Modale } from "@/design-system/composites/Modale";
import { LigneInfo } from "@/design-system/composites/LigneInfo";
import { formaterPrix } from "@/lib/format";
import styles from './PayementModal.module.css';


export type PayementMethod = 'card' | 'twint';
const METHODS: PayementMethod[] = ['card' , 'twint'];

type PayementModalProps = {
    casino: string;
    place: string;
    game: string;
    amount: number;
    onCancel: () => void;
    onPay: (method: PayementMethod) => void;
};

export function PayementModal(props: PayementModalProps) {
    const {casino, place, game, amount, onCancel, onPay} = props;
    const { t } = useTranslation();
    const idMethods = useId();
    const [method, setMethod] = useState<PayementMethod>('card');
    const price = formaterPrix(amount);

        return (
        <Modale
            open
            onClose={onCancel}
            title={t('table.paiement.titre')}
            beforeTitle={<Bandes variante="fine" />}
            actions={
                <>
                    <Bouton variante="secondaire" onClick={onCancel}>
                        {t('table.paiement.annuler')}
                    </Bouton>
                    <Bouton variante="accent" onClick={() => onPay(method)}>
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

            <p id={idMethods} className={`${styles.secondaire} typo-surtitre`}>
                {t('table.paiement.moyen')}
            </p>
            <div className={styles.methods} role="group" aria-labelledby={idMethods}>
                {METHODS.map((m) => (
                    <Filtre key={m} chevron={false} actif={method === m} onClick={() => setMethod(m)}>
                        {t(`table.paiement.moyens.${m}`)}
                    </Filtre>
                ))}
            </div>

            <p className={`${styles.secondaire} typo-legende`}>{t('table.paiement.annulation')}</p>
        </Modale>
    );
}