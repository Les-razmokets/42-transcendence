import { useEffect, useId, useState } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { CasinoStats, Table } from '@transcendence/shared';
import { Bouton, ChampSaisie, Notification } from '@/design-system';
import { formaterPrix } from '@/lib/format';
import { getTables } from '../tables/api';
import { ModaleConfirmation } from '../ModaleConfirmation';
import { getStats, lienExport, type FiltresStats } from './api';
import { cleErreurStats } from './errors';
import { formaterJour, formaterPourcentage, periodeParDefaut, periodeValide } from './calculs';
import styles from './Stats.module.css';

function filtresParDefaut(): FiltresStats {
	return { ...periodeParDefaut(new Date()), table: '' };
}

// telecharge le CSV avec un lien <a download> : la page reste ouverte
// (window.location.assign declencherait « beforeunload » et fermerait la socket)
function telecharger(url: string) {
	const lien = document.createElement('a');
	lien.href = url;
	lien.download = '';
	lien.click();
}

// /admin/casinos/:casinoId/stats : tableau de bord du casino
export function CasinoStatsPage() {
	const { t } = useTranslation();
	const { casinoId = '' } = useParams();
	const idTable = useId();

	const [filtres, setFiltres] = useState<FiltresStats>(filtresParDefaut);
	const [tables, setTables] = useState<Table[]>([]);
	const [stats, setStats] = useState<CasinoStats | null>(null);
	const [erreur, setErreur] = useState<string | null>(null);
	const [erreurTables, setErreurTables] = useState(false);
	const [confirmerExport, setConfirmerExport] = useState(false);

	const valide = periodeValide(filtres.du, filtres.au);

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

	// stats : a chaque changement de filtre, seulement si la periode est valide
	useEffect(() => {
		if (!valide)
			return;
		let annule = false;
		getStats(casinoId, filtres)
			.then((s) => {
				if (annule)
					return;
				setStats(s);
				setErreur(null);
			})
			.catch((err) => {
				if (!annule)
					setErreur(cleErreurStats(err));
			});
		return () => {
			annule = true;
		};
	}, [casinoId, filtres, valide]);

	// periode invalide : message local, sans requete
	const message = valide ? erreur : 'admin.ecranStats.erreurPeriode';
	const nomTable = tables.find((tb) => tb.id === filtres.table)?.name ?? t('admin.ecranStats.toutesLesTables');

	const chiffres = stats && [
		{ cle: 'reservations', valeur: String(stats.totals.reservations) },
		{ cle: 'encaisse', valeur: formaterPrix(stats.totals.collected) },
		{ cle: 'rembourse', valeur: formaterPrix(stats.totals.refunded) },
		{ cle: 'net', valeur: formaterPrix(stats.totals.net) },
		{ cle: 'absences', valeur: formaterPourcentage(stats.totals.noShowRate) },
	];

	function exporter() {
		setConfirmerExport(false);
		telecharger(lienExport(casinoId, filtres));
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
				</div>
				<Bouton variante="secondaire" onClick={() => setFiltres(filtresParDefaut())}>
					{t('admin.ecranStats.reinitialiser')}
				</Bouton>
				<Bouton variante="secondaire" disabled={!valide} onClick={() => setConfirmerExport(true)}>
					{t('admin.ecranStats.exporter')}
				</Bouton>
			</div>

			{message && <Notification variante="erreur">{t(message)}</Notification>}
			{erreurTables && (
				<Notification variante="erreur">{t('admin.ecranStats.erreurTables')}</Notification>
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
