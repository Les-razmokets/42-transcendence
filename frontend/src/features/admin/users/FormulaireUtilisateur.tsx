import { useId, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminUser, AdminUserUpdate, Role } from '@transcendence/shared';
import { Bouton, BoutonRadio, ChampSaisie, Notification } from '@/design-system';
import { Modale } from '@/design-system/composites/Modale';
import { ApiError } from '@/lib/api';
import { telephoneValide } from '@/lib/telephone';
import { cleErreurUtilisateur } from './errors';
import styles from './Users.module.css';

const ROLES: Role[] = ['USER', 'ADMIN'];

type FormulaireUtilisateurProps = {
	utilisateur: AdminUser;
	estMoi: boolean;
	onClose: () => void;
	onValider: (modification: AdminUserUpdate) => Promise<void>;
};

// modale pour modifier un utilisateur (prenom, nom, telephone, et role sauf pour soi-meme)
export function FormulaireUtilisateur(props: FormulaireUtilisateurProps) {
	const {utilisateur, estMoi, onClose, onValider} = props;
	const {t} = useTranslation();
	const idFormulaire = useId();

	const [prenom, setPrenom] = useState(utilisateur.firstName);
	const [nom, setNom] = useState(utilisateur.lastName);
	const [telephone, setTelephone] = useState(utilisateur.phone ?? '');
	const [role, setRole] = useState<Role>(utilisateur.role === 'ADMIN' ? 'ADMIN' : 'USER');
	const [erreur, setErreur] = useState<string | null>(null);
	const [envoi, setEnvoi] = useState(false);

	// verifie les champs, envoie les modifications puis ferme la modale
	async function envoyer(ev: SubmitEvent<HTMLFormElement>) {
		ev.preventDefault();
		setErreur(null);

		if (!prenom.trim() || !nom.trim()) {
			setErreur(t('admin.ecranUtilisateurs.erreurChampsVides'));
			return;
		}
		const tel = telephone.trim();
		if (tel && !telephoneValide(tel)) {
			setErreur(t('admin.ecranUtilisateurs.erreurTelephone'));
			return;
		}

		const modifications: AdminUserUpdate = {
			firstName: prenom.trim(),
			lastName: nom.trim(),
			phone: tel || null,
		};

		if (!estMoi)
			modifications.role = role;

		setEnvoi(true);
		try {
			await onValider(modifications);
			onClose();
		}
		catch (err) {
			// numero bien forme mais refuse par le back (pas suisse) : erreur precise plutot que generique
			if (err instanceof ApiError && err.status === 400 && err.message.includes('phone'))
				setErreur(t('admin.ecranUtilisateurs.erreurTelephone'));
			else
				setErreur(t(cleErreurUtilisateur(err, 'modification')));
		}
		finally {
			setEnvoi(false);
		}
	}

	return (
		<Modale
			open
			onClose={onClose}
			title={t('admin.ecranUtilisateurs.titreModification', {pseudo: utilisateur.pseudo})}
			actions={
				<>
					<Bouton type="button" variante="secondaire" onClick={onClose}>
						{t('admin.ecranUtilisateurs.annuler')}
					</Bouton>
					<Bouton type="submit" form={idFormulaire} disabled={envoi}>
						{envoi ? t('admin.ecranUtilisateurs.enregistrement') : t('admin.ecranUtilisateurs.enregistrer')}
					</Bouton>
				</>
			}
		>
			<form id={idFormulaire} className={styles.formulaire} onSubmit={envoyer} noValidate>
				<ChampSaisie
					libelle={t('admin.ecranUtilisateurs.prenom')}
					autoComplete="off"
					maxLength={50}
					value={prenom}
					onChange={(e) => setPrenom(e.target.value)}
				/>
				<ChampSaisie
					libelle={t('admin.ecranUtilisateurs.nom')}
					autoComplete="off"
					maxLength={50}
					value={nom}
					onChange={(e) => setNom(e.target.value)}
				/>
				<ChampSaisie
					libelle={t('admin.ecranUtilisateurs.telephone')}
					type="tel"
					autoComplete="off"
					aide={t('admin.ecranUtilisateurs.telephoneAide')}
					value={telephone}
					onChange={(e) => setTelephone(e.target.value)}
				/>

				{estMoi ? (
					<p className={`${styles.secondaire} typo-texte-petit`}>
						{t('admin.ecranUtilisateurs.roleBloque')}
					</p>
				) : (
					<fieldset className={styles.roles}>
						<legend className="typo-libelle">{t('admin.ecranUtilisateurs.roleLibelle')}</legend>
						<div className={styles.options}>
							{ROLES.map((r) => (
								<label key={r} className={styles.choix}>
									<BoutonRadio
										name="role"
										value={r}
										checked={role === r}
										onChange={() => setRole(r)}
									/>
									{t(`admin.ecranUtilisateurs.role.${r}`)}
								</label>
							))}
						</div>
					</fieldset>
				)}

				{erreur && <Notification variante="erreur">{erreur}</Notification>}
			</form>
		</Modale>
	);
}
