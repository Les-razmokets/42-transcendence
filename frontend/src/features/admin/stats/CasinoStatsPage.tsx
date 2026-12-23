import { useEffect, useId, useState } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { WS_EVENTS, type CasinoStats, type StatsChangedPayload, type Table } from '@transcendence/shared';
import { Bouton, ChampSaisie, Icone, Notification } from '@/design-system';
import { formaterPrix } from '@/lib/format';
import { socket } from '@/lib/socket';
import { getTables } from '../tables/api';
import { ModaleConfirmation } from '../ModaleConfirmation';
import { roomStaff } from '../useStaffRoom';
import { getStats, telechargerExport, type FiltresStats } from './api';
import { cleErreurExport, cleErreurStats } from './errors';
import { formaterJour, formaterPourcentage, periodeParDefaut, periodeValide } from './calculs';
import { Graphiques, type Mesure } from './Graphiques';
import styles from './Stats.module.css';

// delai pour regrouper une rafale de « stats:changed » en un seul rechargement
const REGROUPEMENT_MS = 2000;

// filtres a l'ouverture : periode par defaut et toutes les tables
function filtresParDefaut(): FiltresStats {
	return { ...periodeParDefaut(new Date()), table: '' };
}

// identifie une demande : les chiffres affiches doivent correspondre a ces filtres-la
function cleDe(casinoId: string, filtres: FiltresStats): string {
	return `${casinoId}|${filtres.du}|${filtres.au}|${filtres.table}`;
}

// donne le fichier au navigateur avec un lien <a download> : la page reste ouverte
// (window.location.assign declencherait « beforeunload » et fermerait la socket)
function enregistrer(contenu: Blob, nom: string) {
	const url = URL.createObjectURL(contenu);
	const lien = document.createElement('a');
	lien.href = url;
	lien.download = nom;
	lien.click();
	// l'adresse « blob: » garde le fichier en memoire : on la libere une fois le telechargement lance
	setTimeout(() => URL.revokeObjectURL(url), 0);
}

// /admin/casinos/:casinoId/stats : tableau de bord du casino
export function CasinoStatsPage() {
	const { t } = useTranslation();
	const { casinoId = '' } = useParams();
	const idTable = useId();

	const [filtres, setFiltres] = useState<FiltresStats>(filtresParDefaut);
	const [tables, setTables] = useState<Table[]>([]);
	// les chiffres ET les filtres qui les ont produits : sans ca, on afficherait
	// les chiffres de l'ancienne periode pendant le chargement de la nouvelle
	const [resultat, setResultat] = useState<{ cle: string; stats: CasinoStats } | null>(null);
	const [erreur, setErreur] = useState<{ cle: string; message: string } | null>(null);
	const [erreurTables, setErreurTables] = useState(false);
	const [confirmerExport, setConfirmerExport] = useState(false);
	const [exportEnCours, setExportEnCours] = useState(false);
	const [erreurExport, setErreurExport] = useState<string | null>(null);
	// mesure des graphiques : gardee ici, car les graphiques sont retires pendant les chargements
	const [mesure, setMesure] = useState<Mesure>('montant');

	const valide = periodeValide(filtres.du, filtres.au);
	const cle = cleDe(casinoId, filtres);

	// tables du filtre : une seule fois par casino
	useEffect(() => {
		let annule = false;
		getTables(casinoId)
			.then((liste) => { // succes
				if (annule)
					return;
				setTables(liste);
				setErreurTables(false);
			})
			.catch(() => { // echec -> toutes les tables, et on previent
				if (!annule)
					setErreurTables(true);
			});
		return () => {
			annule = true;
		};
	}, [casinoId]);

	// stats : au chargement, a chaque changement de filtre, et en direct (stats:changed)
	useEffect(() => {
		if (!valide)
			return;
		let annule = false;
		const demande = cleDe(casinoId, filtres);
		// numero de la derniere requete : une reponse plus ancienne, arrivee en retard, est ignoree
		let numero = 0;

		// demande les stats pour les filtres actuels
		function charger() {
			const mien = ++numero;
			getStats(casinoId, filtres)
				.then((s) => {
					if (annule || mien !== numero)
						return;
					setResultat({ cle: demande, stats: s });
					setErreur(null);
				})
				.catch((err) => {
					if (annule || mien !== numero)
						return;
					setErreur({ cle: demande, message: cleErreurStats(err) });
				});
		}

		// une rafale d'evenements = un seul rechargement, 2 s apres le premier
		let regroup: ReturnType<typeof setTimeout> | undefined;
		function statsChangees({ casinoId: concerne }: StatsChangedPayload) {
			if (concerne !== casinoId || regroup !== undefined)
				return;
			regroup = setTimeout(() => {
				regroup = undefined;
				charger();
			}, REGROUPEMENT_MS);
		}

		charger();
		socket.on(WS_EVENTS.STATS_CHANGED, statsChangees);
		// salle staff (re)jointe : on recharge a chaque fois. A l'ouverture, ca fait une requete de plus,
		// mais un changement arrive entre le premier chargement et l'entree dans la salle n'est jamais perdu
		roomStaff.addEventListener('rejointe', charger);

		return () => {
			annule = true;
			clearTimeout(regroup);
			socket.off(WS_EVENTS.STATS_CHANGED, statsChangees);
			roomStaff.removeEventListener('rejointe', charger);
		};
	}, [casinoId, filtres, valide]);

	// on n'affiche que ce qui correspond aux filtres actuels
	const stats = resultat?.cle === cle ? resultat.stats : null;
	const erreurActuelle = erreur?.cle === cle ? erreur.message : null;
	const chargement = valide && stats === null && erreurActuelle === null;

	// periode invalide : message local, sans requete
	const message = valide ? erreurActuelle : 'admin.ecranStats.erreurPeriode';
	const nomTable = tables.find((tb) => tb.id === filtres.table)?.name ?? t('admin.ecranStats.toutesLesTables');

	const chiffres = stats && [
		{ cle: 'reservations', valeur: String(stats.totals.reservations) },
		{ cle: 'encaisse', valeur: formaterPrix(stats.totals.collected) },
		{ cle: 'rembourse', valeur: formaterPrix(stats.totals.refunded) },
		{ cle: 'net', valeur: formaterPrix(stats.totals.net) },
		{ cle: 'absences', valeur: formaterPourcentage(stats.totals.noShowRate) },
	];

	// telecharge le CSV pour les filtres actuels (apres confirmation dans la modale)
	async function exporter() {
		setConfirmerExport(false);
		setErreurExport(null);
		setExportEnCours(true);
		try {
			const { contenu, nom } = await telechargerExport(casinoId, filtres);
			enregistrer(contenu, nom);
		}
		catch (err) {
			setErreurExport(cleErreurExport(err));
		}
		finally {
			setExportEnCours(false);
		}
	}

	return (
		<section className={styles.page}>
			<div className={styles.entete}>
				<h1 className="typo-titre-1">{t('admin.ecranStats.titre')}</h1>
				<p className={`${styles.secondaire} typo-texte-petit`}>{t('admin.ecranStats.sousTitre')}</p>
			</div>

			<div className={styles.filtres}>
				<ChampSaisie
					type="date"
					libelle={t('admin.ecranStats.du')}
					value={filtres.du}
					max={filtres.au}
					onChange={(e) => setFiltres((f) => ({ ...f, du: e.target.value }))}
				/>
				<ChampSaisie
					type="date"
					libelle={t('admin.ecranStats.au')}
					value={filtres.au}
					min={filtres.du}
					onChange={(e) => setFiltres((f) => ({ ...f, au: e.target.value }))}
				/>
				{/* <select> au style de ChampSaisie : meme hauteur que les dates (MenuDeroulant est une pastille plus petite) */}
				<div className={styles.champ}>
					<label htmlFor={idTable} className="typo-libelle">{t('admin.ecranStats.table')}</label>
					<div className={styles.zoneSelection}>
						<select
							id={idTable}
							className={`${styles.selection} typo-texte-base`}
							value={filtres.table}
							onChange={(e) => setFiltres((f) => ({ ...f, table: e.target.value }))}
						>
							<option value="">{t('admin.ecranStats.toutesLesTables')}</option>
							{tables.map((tb) => (
								<option key={tb.id} value={tb.id}>{tb.name}</option>
							))}
						</select>
						<span className={styles.fleche}>
							<Icone nom="chevron-bas" taille="s" />
						</span>
					</div>
				</div>
				<Bouton variante="secondaire" onClick={() => setFiltres(filtresParDefaut())}>
					{t('admin.ecranStats.reinitialiser')}
				</Bouton>
				<Bouton
					variante="secondaire"
					disabled={!valide || exportEnCours}
					onClick={() => setConfirmerExport(true)}
				>
					{t('admin.ecranStats.exporter')}
				</Bouton>
			</div>

			{message && <Notification variante="erreur">{t(message)}</Notification>}
			{erreurExport && <Notification variante="erreur">{t(erreurExport)}</Notification>}
			{erreurTables && (
				<Notification variante="erreur">{t('admin.ecranStats.erreurTables')}</Notification>
			)}

			{chargement && (
				<p role="status" className={`${styles.chargement} ${styles.secondaire} typo-texte-petit`}>
					{t('admin.ecranStats.chargement')}
				</p>
			)}

			{valide && chiffres && (
				<dl className={styles.chiffres}>
					{chiffres.map((c) => (
						<div key={c.cle} className={styles.carte}>
							<dt className={`${styles.secondaire} typo-surtitre`}>{t(`admin.ecranStats.chiffres.${c.cle}`)}</dt>
							<dd className={`${styles.valeur} typo-titre-2`}>{c.valeur}</dd>
						</div>
					))}
				</dl>
			)}

			{valide && stats && <Graphiques stats={stats} mesure={mesure} onChangerMesure={setMesure} />}

			{confirmerExport && (
				<ModaleConfirmation
					titre={t('admin.ecranStats.exporterTitre')}
					message={t('admin.ecranStats.exporterMessage', {
						du: formaterJour(filtres.du),
						au: formaterJour(filtres.au),
						table: nomTable,
					})}
					libelleConfirmer={t('admin.ecranStats.exporterConfirmer')}
					libelleAnnuler={t('admin.ecranStats.annuler')}
					onConfirmer={exporter}
					onAnnuler={() => setConfirmerExport(false)}
				/>
			)}
		</section>
	);
}
