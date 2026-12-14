import type { HTMLAttributes } from 'react';
import styles from './Selecteur.module.css';

export type OptionSelecteur = {
    valeur: string;
    libelle: string;
};

type SelecteurProps = Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'role'> & {
    /** Nom accessible du groupe, lu par les lecteurs d'écran mais pas affiché. */
    libelle: string;
    /** Partagé par tous les radios : exclusion mutuelle et navigation aux flèches. */
    name: string;
    options: OptionSelecteur[];
    valeur: string;
    onChange: (valeur: string) => void;
};

export function Selecteur(props: SelecteurProps) {
    const { libelle, name, options, valeur, onChange, className, ...reste } = props;

    return (
        <div
            {...reste}
            role="radiogroup"
            aria-label={libelle}
            className={`${styles.groupe} ${className ?? ''}`}
        >
            {options.map((option) => (
                <label key={option.valeur} className={styles.option}>
                    <input
                        type="radio"
                        className={styles.radio}
                        name={name}
                        value={option.valeur}
                        checked={option.valeur === valeur}
                        onChange={() => onChange(option.valeur)}
                    />
                    <span className="typo-libelle">{option.libelle}</span>
                </label>
            ))}
        </div>
    );
}
