import { useEffect, useState, type SubmitEvent } from "react";
import { Link, useNavigate, useLocation, Navigate, useSearchParams } from "react-router";
import { Trans, useTranslation } from "react-i18next";
import { Bandes, Bouton, ChampSaisie, Logo, Notification } from "../../../design-system";
import { ApiError } from "../../../lib/api";
import { SelecteurLangue } from "@/lib/SelecteurLangue";
import { login } from "../api";
import styles from "../Auth.module.css";
import { useSession } from "@/lib/session/contexte";
import type { MyProfileWithMemberships } from "@transcendence/shared";
import { hasAdminAccess } from "@/features/admin/access";

//page de connexion, par email/mot de passe ou avec 42
export function LoginPage() {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const { connect, user, load } = useSession();
	const location = useLocation();
	//on retient si on vient de l'inscription et la page demandee avant le login
	const [afficherSucces] = useState(location.state?.inscrit === true);
	const depart = location.state?.from;
	const [from] = useState<string | null>(depart && depart !== '/' ? depart : null);
	const [searchParams] = useSearchParams();
	const erreurOAuth = searchParams.get('error') === 'oauth';

	//retour a la page demandee, sinon /admin ou le lobby selon le role
	function destination(u: MyProfileWithMemberships): string {
		return from ?? (hasAdminAccess(u) ? '/admin' : '/');
	}

	//on vide le state pour ne pas reafficher "compte cree" apres un rechargement
	useEffect(() => {
		if (location.state?.inscrit)
			navigate(location.pathname, { replace: true, state: null});
	}, [location, navigate]);

	const [email, setEmail] = useState('');
	const [password, setPassword] = useState('');
	const [error, setError] = useState<string | null>(null);
	const [enCours, setEnCours] = useState(false);

	async function envoyer(e: SubmitEvent<HTMLFormElement>) {
		e.preventDefault();
		setError(null);

		if (!email.includes('@') || !password) {
			setError(t('connexion.erreurIdentifiants'));
			return;
		}

		setEnCours(true);
		try {
			//login verifie le mot de passe puis connect recharge la session
			await login(email, password);
			const moi = await connect();
			if (moi === null) {
				setError(t('connexion.erreurGenerique'));
				return;
			}
			navigate(destination(moi), { replace: true});
		} catch(err) {
			if (err instanceof ApiError && err.status === 401)
				setError(t('connexion.erreurIdentifiants'));
			else if (err instanceof ApiError && err.status === 429)
				setError(t('connexion.erreurTropDeTentatives'));
			else
				setError(t('connexion.erreurGenerique'));
		} finally {
			setEnCours(false);
		}
	}
	//deja connecte : pas besoin d'afficher le login
	if (load)
		return (null);
	if (user)
		return <Navigate to={destination(user)} replace/>

	return (
		<div className={styles.page}>
			<div className={styles.langue}>
				<SelecteurLangue/>
			</div>
			<form className={styles.formulaire} onSubmit={envoyer} noValidate>
				<Logo taille="xl"/>
				<Bandes variante="epaisse"/>

				<div className={styles.entete}>
					<h1 className="typo-titre-2">{t('connexion.titre')}</h1>
					<p className={`${styles.secondaire} typo-texte-petit`}>{t('connexion.sousTitre')}</p>
				</div>

				{afficherSucces && !error && <Notification>{t('connexion.compteCree')}</Notification>}
				{erreurOAuth && !error && <Notification variante="erreur">{t('connexion.erreur42')}</Notification>}

				<ChampSaisie
					libelle={t('connexion.email')}
					type="email"
					autoComplete="email"
					placeholder={t('connexion.emailIndication')}
					value={email}
					onChange={(e) => setEmail(e.target.value)}
					erreur={error ?? undefined}
				/>
				<ChampSaisie
					libelle={t('connexion.motDePasse')}
					type="password"
					autoComplete="current-password"
					value={password}
					onChange={(e) => setPassword(e.target.value)}
				/>

				<Bouton type="submit" disabled={enCours} className={styles.large}>
					{ enCours ? t('connexion.enCours') : t('connexion.seConnecter')}
				</Bouton>

				<span className={`${styles.secondaire} typo-legende`}>{t('connexion.ou')}</span>

				<Bouton
					type="button"
					variante="secondaire"
					className={styles.large}
					onClick={() => (window.location.href = '/api/auth/42')}
				>
					{t('connexion.avec42')}
				</Bouton>

				<p className={`${styles.secondaire} typo-texte-petit`}>
					{t('connexion.pasDeCompte')}{' '}
					<Link to='/register' className={styles.lien}>{t('connexion.creerCompte')}</Link>
				</p>

				<p className={`${styles.secondaire} typo-legende`}>
					<Trans
						i18nKey="legal.conditionsEtPolitique"
						components={{
							conditions: <Link to="/terms" target="_blank" className={styles.lien} />,
							confidentialite: <Link to="/privacy" target="_blank" className={styles.lien} />,
						}}
					/>
				</p>
			</form>
		</div>
	);
};
