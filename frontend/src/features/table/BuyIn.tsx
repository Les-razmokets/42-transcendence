import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bouton, Slider } from "@/design-system";
import { formaterBlinde, formaterPrix } from "@/lib/format";
import styles from "./BuyIn.module.css";


type BuyInProps = {
    details: string;
    min: number;
    max: number;
    step: number;
    onContinue: (montant: number) => void;
};

export function BuyIn({ details, min, max, step, onContinue}: BuyInProps) {
    const { t } = useTranslation();
    const idTitle = useId();

    const mid = min + Math.round((max - min) / 2 / step) * step;
    const [montant, setMontant] = useState(mid);

    const shortcut = [
        { cle: 'min', value: min},
        { cle: 'mid', value: mid},
        { cle: 'max', value: max},
    ] as const;

    return (
        <section className={styles.panneau} aria-labelledby={idTitle}>
            <div className={styles.montant}>
                <p className={`${styles.details} typo-surtitre`}>{details}</p>
                <h2 id={idTitle} className="typo-titre-2">{t('table.buyIn.titre')}</h2>
                <p className="typo-affiche-titre">{formaterPrix(montant)}</p>
            </div>

            <div className={styles.choix}>
                <Slider
                    valeur={montant}
                    min={min}
                    max={max}
                    step={step}
                    onChange={setMontant}
                    libelle={t('table.buyIn.titre')}
                    texteValeur={formaterPrix(montant)}
                    texteMin={t('table.buyIn.borneMin', { montant: formaterPrix(min) })}
                    texteMax={t('table.buyIn.borneMax', { montant: formaterPrix(max) })}
                />
                <div className={styles.raccourcis}>
                    {shortcut.map(({ cle, value }) => (
                        <Bouton
                            key={cle}
                            variante="secondaire"
                            className={styles.raccourci}
                            onClick={() => setMontant(value)}
                        >
                            {t(`table.buyIn.${cle}`, { montant: formaterBlinde(value) })}
                        </Bouton>
                    ))}
                </div>
                <Bouton className={styles.continuer} onClick={() => onContinue(montant)}>
                    {t('table.buyIn.continuer')}
                </Bouton>

            </div>

        </section>
    )
}
