import { useState } from 'react';
import { useLoaderData, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Bouton, Notification } from '@/design-system';
import { EnTeteTable } from '@/design-system/composites/EnTete';
import { useSession } from '@/lib/session/contexte';
import { SceneTable } from '@/three';
import { formaterJeu } from '@/lib/format';
import { buyInLimits } from '@transcendence/shared';
import { placesTable } from './format';
import { LegendePlaces } from './LegendePlaces';
import { BuyIn } from './BuyIn';
import { PayementModal, type PayementMethod } from './PayementModal';
import type { loadTable } from './loader';
import styles from './TablePage.module.css';

type Etape = 'choix' | 'descente' | 'assis';

export function TablePage() {
    const donnees = useLoaderData<typeof loadTable>();
    const { user } = useSession();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [choisie, setChoisie] = useState<number | null>(null);
    const [etape, setEtape] = useState<Etape>('choix');
    const [assise, setAssise] = useState(false);
	const [buyIn, setBuyIn] = useState<number | null>(null);
    const [arrivee, setArrivee] = useState<Date | null>(null);

    if (!user)
        return null;
    if (!donnees)
        return <Notification variante="erreur">{t('table.erreurChargement')}</Notification>;

    const { table, casino } = donnees;
    const libres = table.seats.filter((s) => s.status === 'FREE').length;

    function confirmer() {
        setAssise(true);
        setEtape('descente');
    }

    function retour() {
        if (assise) {
            setAssise(false);
            setEtape('descente');
        } else {
            navigate('/', { viewTransition: true });
        }
    }

    function continuer(montant: number, arrival: Date) {
        setBuyIn(montant);
        setArrivee(arrival);
    }

	function pay(method: PayementMethod) {
		if (buyIn == null || choisie == null)
				return;
		//a definir avec stripe
		void method;
		navigate('/reservations/demo', {
			state: {
				casino: casino.name,
				place: t('table.paiement.valeurPlace', {table: table.name, place: choisie + 1}),
				game: formaterJeu(table),
				amount: buyIn,
                arrivalAt: arrivee?.toISOString(),
			},
		});
	}

    const titre = etape === 'assis' && choisie !== null
        ? t('table.titrePlace', { place: choisie + 1, table: table.name })
        : casino.name;
    const details = etape === 'assis'
        ? `${casino.name} · ${formaterJeu(table)}`
        : `${table.name} · ${formaterJeu(table)}`;

    return (
        <div className={`${styles.page} ${assise ? styles.pageAssise : ''}`}>
            <EnTeteTable
                userName={`${user.firstName} ${user.lastName}`}
                libelleAccount={t('entete.monCompte')}
                titre={titre}
                details={details}
                libelleReturn={assise ? t('table.seLever') : t('table.retour')}
                onRetour={retour}
            />
            <main className={styles.contenu}>
                <div className={styles.scene} style={{ viewTransitionName: `table-${table.id}` }}>
                    <SceneTable
                        places={placesTable(table, choisie)}
                        onChoisir={setChoisie}
                        placeAssise={assise ? choisie : null}
                        onAssis={() => setEtape('assis')}
                        onDebout={() => setEtape('choix')}
                    />
                </div>

                {etape === 'choix' && (
                    <>
                        <p className={`${styles.consigne} typo-surtitre`}>
                            {t('table.choisisTaPlace', { count: libres })}
                        </p>
                        <div className={styles.bas}>
                            {choisie !== null && (
                                <Bouton onClick={confirmer}>
                                    {t('table.confirmer', { place: choisie + 1 })}
                                </Bouton>
                            )}
                            <LegendePlaces />
                        </div>
                    </>
                )}

				{etape == 'assis' && (
					<BuyIn
						details={details}
						{...buyInLimits(table.bigBlind * 100)}
                        onContinue={continuer}
					/>
				)}
				{buyIn !== null && choisie !== null && (
                    <PayementModal
                        casino={casino.name}
                        place={t('table.paiement.valeurPlace', { table: table.name, place: choisie + 1 })}
                        game={formaterJeu(table)}
                        amount={buyIn}
                        onCancel={() => setBuyIn(null)}
                        onPay={pay}
                    />
                )}
            </main>
        </div>
    );
}

