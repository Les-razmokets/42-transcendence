import { useEffect, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminUser, AdminUsersPage as PageUtilisateurs, AdminUserUpdate } from '@transcendence/shared';
import { Badge, Bouton, ChampSaisie, Notification } from '@/design-system';
import { useCurrentUser } from '../useCurrentUser';
import { ApiError } from '@/lib/api';
import { FormulaireUtilisateur } from './FormulaireUtilisateur';
import { ModaleConfirmation } from '../ModaleConfirmation';
import { cleErreurUtilisateur } from './errors';
import { getUsers, PAR_PAGE, updateUser, deleteUser } from './api';
import styles from './Users.module.css';

// page Utilisateurs (ADMIN seulement) : liste par pages, recherche, modification et suppression
export function AdminUsersPage() {
	const {t} = useTranslation();
	const user = useCurrentUser();

	const [page, setPage] = useState(1);
	const [recherche, setRecherche] = useState('');

	const [saisie, setSaisie] = useState('');

	const [donnees, setDonnees] = useState<PageUtilisateurs | null>(null);
	const [erreurChargement, setErreurChargement] = useState(false);
	const [aModifier, setAModifier] = useState<AdminUser | null>(null);

	const [aSupprimer, setASupprimer] = useState<AdminUser | null>(null);
	const [enCours, setEnCours] = useState<string | null>(null);
	const [erreurAction, setErreurAction] = useState<string | null>(null);

	const estAdmin = user?.role === 'ADMIN';

	useEffect(() => {
		if (!estAdmin)
			return;
		let annule = false;

		// charge la page d'utilisateurs pour la recherche actuelle
		async function charger() {
			try {
				const resultat = await getUsers(page, recherche);
				if (!annule) {
					setDonnees(resultat);
					setErreurChargement(false);
				}
			}
			catch {
				if (!annule)
					setErreurChargement(true);
			}
		}

		charger();
		return () => {annule = true;};
	}, [estAdmin, page, recherche]);

	if (!user)
		return null;
	if (!estAdmin)
		return <p>{t('admin.accesRefuse')}</p>;

	// recharge apres une action ; si la page est devenue vide, revient a celle d'avant
	async function recharger() {
		try {
			const resultat = await getUsers(page, recherche);
			if (resultat.items.length === 0 && page > 1)
				setPage(page - 1);
			else
				setDonnees(resultat);
			setErreurChargement(false);
		}
		catch {
			setErreurChargement(true);
		}
	}

	// enregistre les modifications ; l'erreur repart au formulaire (404 = on recharge)
	async function modifier(utilisateur: AdminUser, modifications: AdminUserUpdate) {
		try {
			const modifie = await updateUser(utilisateur.id, modifications);
			setDonnees((d) => d && { ...d, items: d.items.map((u) => (u.id === modifie.id ? modifie : u)) });
		}
		catch (err) {
			if (err instanceof ApiError && err.status === 404)
				recharger();
			throw err;
		}
	}

	// supprime l'utilisateur puis recharge la page
	async function supprimer(utilisateur: AdminUser) {
		setASupprimer(null);
		setErreurAction(null);
		setEnCours(utilisateur.id);
		try {
			await deleteUser(utilisateur.id);
			await recharger();
		}
		catch (err) {
			setErreurAction(t(cleErreurUtilisateur(err, 'suppression')));
			if (err instanceof ApiError && err.status === 404)
				await recharger();
		}
		finally {
			setEnCours(null);
		}
	}

	// lance la recherche et revient a la page 1
	function rechercher(ev: SubmitEvent<HTMLFormElement>) {
		ev.preventDefault();
		setRecherche(saisie.trim());
		setPage(1);
	}

	// efface la recherche et revient a la page 1
	function effacer() {
		setSaisie('');
		setRecherche('');
		setPage(1);
	}

	const pages = donnees ? Math.max(1, Math.ceil(donnees.total / PAR_PAGE)) : 1;

	return (
		<section className={styles.page}>
			<h1 className="typo-titre-1">{t('admin.utilisateurs')}</h1>
			<form className={styles.recherche} onSubmit={rechercher} role="search">
				<ChampSaisie
					libelle={t('admin.ecranUtilisateurs.recherche')}
					type="search"
					autoComplete="off"
					value={saisie}
					onChange={(e) => setSaisie(e.target.value)}
				/>
				<Bouton type="submit">{t('admin.ecranUtilisateurs.rechercher')}</Bouton>
				{recherche && (
					<Bouton
						type="button"
						variante="secondaire"
						onClick={effacer}
					>
						{t('admin.ecranUtilisateurs.effacer')}
					</Bouton>
				)}
			</form>

			{erreurAction && <Notification variante="erreur">{erreurAction}</Notification>}

			{erreurChargement && (
				<Notification variante="erreur">{t('admin.ecranUtilisateurs.erreurChargement')}</Notification>
			)}

			{donnees && (
				<p className={`${styles.secondaire} typo-texte-petit`}>
					{t('admin.ecranUtilisateurs.total', {count: donnees.total})}
				</p>
			)}

			{donnees?.items.length === 0 && (
				<p className="typo-texte-base">
					{recherche
					? t('admin.ecranUtilisateurs.aucunResultat', {recherche})
					: t('admin.ecranUtilisateurs.aucun')}
				</p>
			)}

			{donnees && donnees.items.length > 0 && (
				<ul className={styles.liste}>
					{donnees.items.map((u: AdminUser) => (
						<li key={u.id} className={styles.ligne}>
							<div className={styles.info}>
								<span className="typo-texte-fort">
									{u.pseudo}
									{u.id === user.id && ` ${t('admin.ecranUtilisateurs.toi')}`}
								</span>
								<span className={`${styles.secondaire} typo-texte-petit`}>
									{u.firstName} {u.lastName} · {u.email}
								</span>
							</div>
							<div className={styles.actions}>
								<Badge variante={u.role === 'ADMIN' ? 'info' : 'neutre'}>
									{t(`admin.ecranUtilisateurs.role.${u.role}`)}
								</Badge>
								<Bouton
									type="button"
									variante="secondaire"
									aria-label={t('admin.ecranUtilisateurs.modifierQui', {pseudo: u.pseudo})}
									onClick={() => setAModifier(u)}
								>
									{t('admin.ecranUtilisateurs.modifier')}
								</Bouton>
								{u.id !== user.id && (
									<Bouton
										type="button"
										variante="secondaire"
										disabled={enCours === u.id}
										aria-label={t('admin.ecranUtilisateurs.supprimerQui', {pseudo: u.pseudo})}
										onClick={() => setASupprimer(u)}
									>
										{t('admin.ecranUtilisateurs.supprimer')}
									</Bouton>
								)}
							</div>
						</li>
					))}
				</ul>
			)}

			{pages > 1 && (
				<nav className={styles.pagination} aria-label={t('admin.ecranUtilisateurs.pagination')}>
					<Bouton
						type="button"
						variante="secondaire"
						disabled={page <= 1}
						onClick={() => setPage((p) => p - 1)}
					>
						{t('admin.ecranUtilisateurs.precedente')}
					</Bouton>
					<span className="typo-texte-petit">
						{t('admin.ecranUtilisateurs.numeroPage', {page, pages})}
					</span>
					<Bouton
						type="button"
						variante="secondaire"
						disabled={page >= pages}
						onClick={() => setPage((p) => p + 1)}
					>
						{t('admin.ecranUtilisateurs.suivante')}
					</Bouton>
				</nav>
			)}
			{aModifier && (
				<FormulaireUtilisateur
					utilisateur={aModifier}
					estMoi={aModifier.id === user.id}
					onClose={() => setAModifier(null)}
					onValider={(modifications) => modifier(aModifier, modifications)}
				/>
			)}
			{aSupprimer && (
				<ModaleConfirmation
					titre={t('admin.ecranUtilisateurs.titreSuppression')}
					message={t('admin.ecranUtilisateurs.confirmerSuppression', {pseudo: aSupprimer.pseudo})}
					libelleConfirmer={t('admin.ecranUtilisateurs.confirmerSupprimer')}
					libelleAnnuler={t('admin.ecranUtilisateurs.annuler')}
					onConfirmer={() => supprimer(aSupprimer)}
					onAnnuler={() => setASupprimer(null)}
				/>
			)}
		</section>
	);
}
