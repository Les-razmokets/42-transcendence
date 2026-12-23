import { Link } from "react-router";
import { VueTable, normalisePlaces } from "./VueTable";
import type { EtatChaise } from "./Chaise";
import styles from './CarteTable.module.css';

type CarteTableProps = {
    casino: string;
    details: string;
    places: EtatChaise[];
    link: string;
    nomTransition?: string;
};

export function CarteTable(props: CarteTableProps) {
    const { casino, details, link, nomTransition} = props;
    const places = normalisePlaces(props.places);
    const complete = places.every((p) => p === 'occupee');

    const contenu = (
        <>
            <div className={`${styles.cadreTable} zoom-table`} style={{ viewTransitionName: nomTransition}}>
                <VueTable places={places}/>
            </div>
            <span className="typo-titre-3">{casino}</span>
            <span className={`${styles.details} typo-texte-petit`}>{details}</span>
        </>
    );

    //table pleine : pas de lien, on ne peut pas cliquer
    if (complete) {
        return <div className={`${styles.carte} ${styles.complete}`}>{contenu}</div>;
    }

    return (
        <Link to={link} viewTransition className={styles.carte}>
            {contenu}
        </Link>
    );
}