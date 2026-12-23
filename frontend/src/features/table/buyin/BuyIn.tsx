import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bouton, Slider } from "@/design-system";
import { formaterFrancs, formaterHeure, formaterPrix } from "@/lib/format";
import styles from "./BuyIn.module.css";
import { MenuDeroulant } from "@/design-system/composites/MenuDeroulant";
import { creneauxArrivee } from "../format";


type BuyInProps = {
    details: string;
    min: number;
    max: number;
    step: number;
    bloque?: boolean;
    onContinue: (montant: number, arrival: Date) => void;
};

//choix de l'heure d'arrivee et du montant avant de payer
export function BuyIn(props: BuyInProps) {
    const { details, min, max, step, bloque = false, onContinue} = props;
    const { t } = useTranslation();
    const idTitle = useId();
    const idBloque = useId();

    //milieu entre min et max, arrondi au pas du slider
    const mid = min + Math.round((max - min) / 2 / step) * step;
    const [montant, setMontant] = useState(mid);
    //creneaux calcules une seule fois a l'ouverture
    const [arrivals] = useState(() => creneauxArrivee(new Date()));
    const heures = arrivals.map(formaterHeure);
    const [heure, setHeure] = useState<string | null>(null);
    const index = heure === null ? -1 : heures.indexOf(heure);
    const arrival = index === -1 ? null : arrivals[index];

    //boutons raccourcis min / milieu / max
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
                <MenuDeroulant
                    libelle={t('table.buyIn.arrivee')}
                    options={heures}
                    valeur={heure}
                    onChange={setHeure}
                    sens="haut"
                />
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
                            {t(`table.buyIn.${cle}`, { montant: formaterFrancs(value) })}
                        </Bouton>
                    ))}
                </div>
                <Bouton 
                    className={styles.continuer}
                    disabled={bloque || arrival === null}
                    aria-describedby={bloque ? idBloque : undefined}
                    onClick={() => arrival && onContinue(montant, arrival)}>
                    {t('table.buyIn.continuer')}
                </Bouton>
                {bloque && (
                    <p id={idBloque} className={`${styles.details} typo-texte-base`}>{t('table.buyIn.reserveJoueurs')}</p>
                )}

            </div>

        </section>
    )
}
