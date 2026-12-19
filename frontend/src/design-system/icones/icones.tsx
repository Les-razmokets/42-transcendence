import { icones, type NomIcone } from "./icones.data";
import styles from './Icone.module.css';

type IconProps = {
    nom: NomIcone,
    taille?: 's' | 'm' | 'l',
    libelle?: string,
};

export function Icone({nom, taille = 'l', libelle } : IconProps) {
    return (
        <svg
        className={styles[taille]}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        role={libelle ? 'img' : undefined}
        aria-label={libelle}
        aria-hidden={libelle ? undefined : true}
        >
            <path d={icones[nom]}/>
        </svg>
    )
}



