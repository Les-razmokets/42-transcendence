import styles from "./Avatar.module.css"

type AvatarProps = {
    nom: string;
    taille?: 'm' | 'l';
};

const classesTypo = {
    m: 'typo-libelle-fort',
    l: 'typo-titre-3',
} as const;

function initialeNom(nom: string) : string {
    const initiales = nom
        .trim()
        .split(/\s+/)
        .map((m) => m.match(/[\p{L}\p{N}]/u)?.[0])
        .filter((c) => c !== undefined)
        .slice(0, 2)
        .join('')
        .toUpperCase();
    return initiales || '?';
}

export function Avatar(props: AvatarProps) {
    const { nom, taille = 'm'} = props;
    return (
        <span className={`${styles.avatar} ${styles[taille]} ${classesTypo[taille]}`} aria-hidden="true">
            {initialeNom(nom)}
        </span>
    );
}