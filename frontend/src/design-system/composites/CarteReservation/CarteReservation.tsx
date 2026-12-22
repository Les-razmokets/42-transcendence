import { Bouton } from "../../primitives/Bouton";
import { QrCode } from "../../primitives/QrCode";
import styles from "./CarteReservation.module.css";

type CarteReservationProps = {
    casino: string;
    date: string;
    table: string;
    buyIn: string;
    reference: string;
    libelleQr: string;
    status: 'a-venir' | 'passee' | 'en-attente';
    libelleAfficheQr: string;
    libelleReprendre?: string;
    libelleAnnuler: string;
    onAfficherQr: () => void;
    onAnnuler?: () => void;
    onReprendre?: () => void;
};

export function CarteReservation(props: CarteReservationProps) {
    const { casino, date, table, buyIn, reference, libelleQr, status, libelleAfficheQr, libelleAnnuler, libelleReprendre, onAfficherQr, onAnnuler, onReprendre} = props;

    const aVenir = status === 'a-venir';
    const enAttente = status === 'en-attente';

    return (
        <article className={`${styles.carte} ${status === 'passee' ? styles.passee : ''}`}>
            <div className={styles.contenu}>
                {!enAttente && (
                    <div className={styles.qr}>
                        <QrCode valeur={reference} libelle={libelleQr} taille={72}/>
                    </div>  
                )}

                <div className={styles.info}>
                    <span className="typo-titre-3">{casino}</span>
                    <span className="typo-texte-petit">{date}</span>
                    <span className={`${styles.secondaire} typo-legende`}>{table}</span>
                    <span className="typo-libelle">{buyIn}</span>
                </div>
            </div>

            {aVenir && (
                <div className={styles.action}>
                    <Bouton onClick={onAfficherQr}>{libelleAfficheQr}</Bouton>
                    {onAnnuler && <Bouton variante="secondaire" onClick={onAnnuler}>{libelleAnnuler}</Bouton>}
                </div>
            )}

            {enAttente && onReprendre && (
                <div className={styles.action}>
                    <Bouton onClick={onReprendre}>{libelleReprendre}</Bouton>
                </div>
            )}
        </article>
    );
}