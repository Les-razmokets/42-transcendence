import { useId, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_BLIND, type PokerVariant } from '@transcendence/shared';
import { Bouton, BoutonRadio, ChampSaisie, Notification } from '@/design-system';
import { Modale } from '@/design-system/composites/Modale';
import type { ConfigTable } from './api';
import { cleErreurTable, type ActionTable } from './errors';
import {
	placesMax,
	validerTable,
	versConfigTable,
	type ChampsTable,
	type ErreursTable,
} from './formulaire';
import { LONGUEUR_MAX } from '../settings/formulaire';
import styles from './Tables.module.css';

const VARIANTES: PokerVariant[] = ['TEXAS_HOLDEM', 'OMAHA'];

type FormulaireTableProps = {
	titre: string;
	libelleValider: string;
	libelleEnCours: string;
	initial: ChampsTable;
	action: ActionTable;
	onClose: () => void;
	onValider: (config: ConfigTable) => Promise<void>;
}

// modale du formulaire de table (creation ou modification), verifie avant d'envoyer
export function FormulaireTable(props: FormulaireTableProps) {
	const {titre, libelleValider, libelleEnCours, initial , action ,onClose, onValider} = props;
	const {t} = useTranslation();
	const idFormulaire = useId();

	const [champs, setChamps] = useState<ChampsTable>(initial);
	const [erreurs, setErreurs] = useState<ErreursTable>({});
	const [erreurServeur, setErreurServeur] = useState<string | null>(null);
	const [envoi, setEnvoi] = useState(false);

	const max = placesMax(champs.variante);

	// change un champ du formulaire
	function modifier<K extends keyof ChampsTable>(cle: K, valeur: ChampsTable[K]) {
		setChamps((c) => ({...c, [cle]: valeur}));
	}

	// traduit la cle d'erreur d'un champ
	function message(cle?: string) {
		// max = places de la variante ; maxNom = longueur du nom (même règle que le nom du casino)
		return cle ? t(cle, {max, maxBlinde: MAX_BLIND, maxNom: LONGUEUR_MAX}) : undefined;
	}

	// verifie les champs, envoie la config puis ferme la modale ; sinon affiche l'erreur du back
	async function envoyer(ev: SubmitEvent<HTMLFormElement>) {
		ev.preventDefault();
		setErreurServeur(null);

		const e = validerTable(champs);
		setErreurs(e);
		if (Object.keys(e).length > 0)
			return;

		setEnvoi(true);
		try {
			await onValider(versConfigTable(champs));
			onClose();
		}
		catch(err) {
			setErreurServeur(t(cleErreurTable(err, action)));
		}
		finally {
			setEnvoi(false);
		}
	}
	return (
		<Modale
		open
		onClose={onClose}
		title={titre}
		actions={
			<>
			<Bouton type="button" variante="secondaire" onClick={onClose}>
				{t('admin.ecranTables.annuler')}
			</Bouton>
			<Bouton type="submit" form={idFormulaire} disabled={envoi}>
				{envoi ? libelleEnCours : libelleValider}
			</Bouton>
			</>
			}
		>
			<form id={idFormulaire} className={styles.formulaire} onSubmit={envoyer} noValidate>
				<ChampSaisie
					libelle={t('admin.ecranTables.nom')}
					autoComplete="off"
					value={champs.nom}
					onChange={(e) => modifier('nom', e.target.value)}
					erreur={message(erreurs.nom)}
					maxLength={LONGUEUR_MAX}
				/>
				<fieldset className={styles.choixVariante}>
					<legend className="typo-libelle">{t('admin.ecranTables.variante')}</legend>
					<div className={styles.options}>
						{VARIANTES.map((v) => (
							<label key={v} className={styles.choix}>
								<BoutonRadio
									name="variante"
									value={v}
									checked={champs.variante === v}
									onChange={() => modifier('variante', v)}
								/>
								{t(`admin.ecranTables.variantes.${v}`)}
							</label>
						))}
					</div>
				</fieldset>
				<div className={styles.blindes}>
					<ChampSaisie
						libelle={t('admin.ecranTables.petiteBlinde')}
						inputMode="decimal"
						autoComplete="off"
						value={champs.petiteBlinde}
						onChange={(e) => modifier('petiteBlinde', e.target.value)}
						erreur={message(erreurs.petiteBlinde)}
					/>
					<ChampSaisie
						libelle={t('admin.ecranTables.grosseBlinde')}
						inputMode="decimal"
						autoComplete="off"
						value={champs.grosseBlinde}
						onChange={(e) => modifier('grosseBlinde', e.target.value)}
						erreur={message(erreurs.grosseBlinde)}
					/>
				</div>
				<ChampSaisie
					libelle={t('admin.ecranTables.places')}
					type="number"
					min={2}
					max={max}
					aide={t('admin.ecranTables.placesAide', {max})}
					value={champs.places}
					onChange={(e) => modifier('places', e.target.value)}
					erreur={message(erreurs.places)}
				/>

				{erreurServeur && <Notification variante="erreur">{erreurServeur}</Notification>}
			</form>
		</Modale>
	)
}

