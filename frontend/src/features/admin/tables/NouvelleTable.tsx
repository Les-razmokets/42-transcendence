import { useId, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PokerVariant, Table } from '@transcendence/shared';
import { Bouton, BoutonRadio, ChampSaisie, Notification } from '@/design-system';
import { Modale } from '@/design-system/composites/Modale';
import { createTable } from './api';
import { cleErreurTable } from './errors';
import {
	placesMax,
	validerTable,
	versConfigTable,
	type ChampsTable,
	type ErreursTable,
} from './formulaire';
import styles from './Tables.module.css';

const VARIANTES: PokerVariant[] = ['TEXAS_HOLDEM', 'OMAHA'];

const VIDE: ChampsTable = {
	nom: '',
	variante: 'TEXAS_HOLDEM',
	petiteBlinde: '',
	grosseBlinde: '',
	places: '9',
};

type NouvelleTableProps = {
	open: boolean;
	casinoId: string;
	onClose: () => void;
	onCree: (table: Table) => void;
};

export function NouvelleTable(props: NouvelleTableProps) {
	const {open, casinoId, onClose, onCree} = props;
	const {t} = useTranslation();
	const idFormulaire = useId();

	const [champs, setChamps] = useState<ChampsTable>(VIDE);
	const [erreurs, setErreurs] = useState<ErreursTable>({});
	const [erreurServeur, setErreurServeur] = useState<string | null>(null);
	const [envoi, setEnvoi] = useState(false);

	const max = placesMax(champs.variante);

	function modifier<K extends keyof ChampsTable>(cle: K, valeur: ChampsTable[K]) {
		setChamps((c) => ({...c, [cle]: valeur}));
	}

	function message(cle?: string) {
		return cle ? t(cle, {max}) : undefined;
	}

	function fermer() {
		setChamps(VIDE);
		setErreurs({});
		setErreurServeur(null);
		onClose();
	}

	async function envoyer(ev: SubmitEvent<HTMLFormElement>) {
		ev.preventDefault();
		setErreurServeur(null);

		const e = validerTable(champs);
		setErreurs(e);
		if (Object.keys(e).length > 0)
			return;

		setEnvoi(true);
		try {
			const table = await createTable(casinoId, versConfigTable(champs));
			onCree(table);
			fermer();
		}
		catch(err) {
			setErreurServeur(t(cleErreurTable(err, 'creation')));
		}
		finally {
			setEnvoi(false);
		}
	}
	return (
		<Modale
		open={open}
		onClose={fermer}
		title={t('admin.ecranTables.titreFormulaire')}
		actions={
			<>
			<Bouton type="button" variante="secondaire" onClick={fermer}>
				{t('admin.ecranTables.annuler')}
			</Bouton>
			<Bouton type="submit" form={idFormulaire} disabled={envoi}>
				{envoi ? t('admin.ecranTables.creation') : t('admin.ecranTables.creer')}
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

