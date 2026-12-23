import { ApiError } from '@/lib/api';
import { useEffect, useState, type SubmitEvent } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { CasinoRole, PublicMember } from '@transcendence/shared';
import { Badge, Bouton, BoutonRadio, ChampSaisie, Notification } from '@/design-system';
import { useCurrentUser } from '../useCurrentUser';
import { ModaleConfirmation } from '../ModaleConfirmation';
import {
	canAddRole,
	canChangeRoles,
	canManageCasino,
	canRemoveMember,
	getCasinoAccess,
} from '../access';
import { addMember, changeMemberRole, getMembers, removeMember } from './api';
import { cleErreur } from './errors';
import styles from './Members.module.css';

const ROLES: CasinoRole[] = ['FLOOR', 'OWNER'];

// page Personnel d'un casino : liste des membres, ajout, retrait et changement de role
export function CasinoMembersPage() {
	const { t } = useTranslation();
	const user = useCurrentUser();
	const { casinoId = '' } = useParams();

	const [membres, setMembres] = useState<PublicMember[] | null>(null);
	const [erreurChargement, setErreurChargement] = useState(false);

	const [pseudo, setPseudo] = useState('');
	const [role, setRole] = useState<CasinoRole>('FLOOR');
	const [erreurAjout, setErreurAjout] = useState<string | null>(null);
	const [envoi, setEnvoi] = useState(false);

	const [erreurAction, setErreurAction] = useState<string | null>(null);
	const [enCours, setEnCours] = useState<string | null>(null);
	const [aRetirer, setARetirer] = useState<PublicMember | null>(null);

	useEffect(() => {
		let annule = false;

		// charge les membres du casino (a l'ouverture et quand on change de casino)
		async function charger() {
			setMembres(null);
			setErreurChargement(false);
			try {
				const liste = await getMembers(casinoId);
				if (!annule)
					setMembres(liste);
			}
			catch {
				if (!annule)
					setErreurChargement(true);
			}
		}

		charger();
		return () => {annule = true;};
	}, [casinoId]);

	if (!user)
		return null;

	const access = getCasinoAccess(user, casinoId);
	const rolesAjoutables = ROLES.filter((r) => canAddRole(access, r));

	// recharge les membres apres une action
	async function recharger() {
		try {
			setMembres(await getMembers(casinoId));
			setErreurChargement(false);
		}
		catch {
			//garder l'ancienne liste
			setErreurChargement(true);
		}
	}

	// verifie le pseudo, ajoute le membre a la liste et vide le formulaire ; 409 = on recharge
	async function ajouter(ev: SubmitEvent<HTMLFormElement>) {
		ev.preventDefault();
		setErreurAjout(null);
		setErreurAction(null);

		const p = pseudo.trim();
		if (!p) {
			setErreurAjout(t('admin.membres.erreurPseudoVide'));
			return;
		}

		setEnvoi(true);
		try {
			const nouveau = await addMember(casinoId, p, role);
			setMembres((liste) => [... (liste ?? []), nouveau])
			setPseudo('');
			setRole('FLOOR');
		}
		catch (err) {
			setErreurAjout(t(cleErreur(err)));
			if (err instanceof ApiError && err.status === 409) {
				await recharger();
			}
		}
		finally {
			setEnvoi(false);
		}
	}

	// si le membre n'existe plus (404) : message + rechargement et renvoie true, sinon false
	async function membreDisparu(err: unknown, membre: PublicMember): Promise<boolean> {
		if (!(err instanceof ApiError) || err.status !== 404)
			return false;
		setErreurAction(t('admin.membres.erreurMembreDisparu', {pseudo: membre.pseudo}));
		await recharger();
		return true;
	}

	// retire le membre du casino puis de la liste
	async function retirer(membre: PublicMember) {
		setARetirer(null);
		setErreurAction(null);
		setEnCours(membre.pseudo);
		try {
			await removeMember(casinoId, membre.pseudo);
			setMembres((liste) => liste?.filter((m) => m.pseudo !== membre.pseudo) ?? null);
		}
		catch (err) {
			if (!(await membreDisparu(err, membre)))
				setErreurAction(t(cleErreur(err)));
		}
		finally {
			setEnCours(null);
		}
	}

	// passe le membre de FLOOR a OWNER ou l'inverse
	async function changerRole(membre: PublicMember) {
		const nouveauRole: CasinoRole = membre.role === 'OWNER' ? 'FLOOR' : 'OWNER';

		setErreurAction(null);
		setEnCours(membre.pseudo);
		try {
			const modifie = await changeMemberRole(casinoId, membre.pseudo, nouveauRole);
			setMembres((liste) => liste?.map((m) => (m.pseudo === membre.pseudo ? modifie : m)) ?? null);
		} catch (err) {
			if (!(await membreDisparu(err, membre)))
				setErreurAction(t(cleErreur(err)));
		}
		finally {
			setEnCours(null);
		}
	}

	return (
		<section className={styles.page}>
			<h1 className="typo-titre-1">{t('admin.personnel')}</h1>

			{canManageCasino(access) && (
				<form className={styles.formulaire} onSubmit={ajouter} noValidate>
					<h2 className="typo-titre-3">{t('admin.membres.ajouterTitre')}</h2>

					<ChampSaisie
						libelle={t('admin.membres.pseudo')}
						autoComplete="off"
						value={pseudo}
						onChange={(e) => setPseudo(e.target.value)}
						erreur={erreurAjout ?? undefined}
					/>

					{rolesAjoutables.length > 1 &&(
						<fieldset className={styles.roles}>
							<legend className="typo-libelle">{t('admin.membres.roleLibelle')}</legend>
							<div className={styles.options}>
								{rolesAjoutables.map((r) => (
									<label key={r} className={styles.choix}>
										<BoutonRadio
											name="role"
											value={r}
											checked={role === r}
											onChange={() => setRole(r)}
										/>
										{t(`admin.membres.role.${r}`)}
									</label>
								))}
							</div>
						</fieldset>
					)}
					<Bouton type="submit" disabled={envoi} className={styles.bouton}>
						{envoi ? t('admin.membres.ajoutEnCours') : t('admin.membres.ajouter')}
					</Bouton>
				</form>
			)}

			{erreurAction && <Notification variante="erreur">{erreurAction}</Notification>}
			{erreurChargement && (
				<Notification variante="erreur">{t('admin.membres.erreurChargement')}</Notification>
			)}

			{membres?.length === 0 && (
				<p className="typo-texte-base">{t('admin.membres.aucun')}</p>
			)}

			{membres && membres.length > 0 && (
				<ul className={styles.liste}>
					{membres.map((m) => {
						const autreRole: CasinoRole = m.role === 'OWNER' ? 'FLOOR' : 'OWNER';
						const libelleAutre = t(`admin.membres.role.${autreRole}`);

						return (
							<li key={m.pseudo} className={styles.ligne}>
								<span className={`${styles.pseudo} typo-texte-fort`}>{m.pseudo}</span>
								<Badge variante={m.role === 'OWNER' ? 'info' : 'neutre'}>
									{t(`admin.membres.role.${m.role}`)}
								</Badge>

								<div className={styles.actions}>
									{canChangeRoles(user) && m.pseudo !== user.pseudo && (
										<Bouton
											type="button"
											variante="secondaire"
											disabled={enCours === m.pseudo}
											onClick={() => changerRole(m)}
											aria-label={t('admin.membres.passerQui', {pseudo: m.pseudo, role: libelleAutre})}
										>
											{t('admin.membres.passer', {role: libelleAutre})}
										</Bouton>
									)}
									{canRemoveMember(access, m.role) && (
										<Bouton
											type="button"
											variante="accent"
											disabled={enCours === m.pseudo}
											onClick={() => setARetirer(m)}
											aria-label={t('admin.membres.retirerQui', {pseudo: m.pseudo})}
										>
											{t('admin.membres.retirer')}
										</Bouton>
									)}
								</div>
							</li>
						);
					})}
				</ul>
			)}
			{aRetirer && (
				<ModaleConfirmation
					titre={t('admin.membres.titreRetrait')}
					message={t('admin.membres.confirmerRetrait', {pseudo: aRetirer.pseudo})}
					libelleConfirmer={t('admin.membres.retirer')}
					libelleAnnuler={t('admin.membres.annuler')}
					onConfirmer={() => retirer(aRetirer)}
					onAnnuler={() => setARetirer(null)}
				/>
			)}
		</section>
	);
}
