import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { OAUTH_PSEUDO_PREFIX, PSEUDO_MAX_LEN, PSEUDO_PATTERN, type MyProfileWithMemberships } from "@transcendence/shared";
import { Bouton, ChampSaisie, Notification } from "@/design-system";
import { LigneInfo } from "@/design-system/composites/LigneInfo";
import { ApiError } from "@/lib/api";
import { useSession } from "@/lib/session/contexte";
import { updateMe, type ModifProfil } from "../api";
import styles from './InformationsPage.module.css';
import { getLocale } from "@/lib/format";
import { NOM_MAX_LEN } from "../../auth/validation";
import { telephoneValide } from "@/lib/telephone";

type Champs = { prenom: string; nom: string; pseudo: string; tel: string };
type Erreurs = Partial<Record<keyof Champs, string>>;
type Message = { variante: 'succes' | 'erreur'; texte: string};

//remplit le formulaire avec le profil actuel
function depuisProfil(u: MyProfileWithMemberships): Champs {
    return { prenom: u.firstName, nom: u.lastName, pseudo: u.pseudo, tel: u.phone ?? ''};
}

export function InformationsPage() {
    const { t } = useTranslation();
    const { user, connect } = useSession();
    const [champs, setChamps] = useState<Champs>(() => (user ? depuisProfil(user) : {prenom: '', nom: '', pseudo: '', tel: ''}));
    const [erreurs, setErreurs] = useState<Erreurs>({});
    const [envoi, setEnvoi] = useState(false);
    const [message, setMessage] = useState<Message | null>(null);
    const dateNaissance = new Intl.DateTimeFormat(getLocale(), {day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'});

    if (!user)
        return null;

    //change un champ et efface son erreur
    function modifier(cle: keyof Champs, valeur: string) {
        setChamps((avant) => ({...avant, [cle]: valeur}));
        setErreurs((avant) => ({...avant, [cle]: undefined}));
        setMessage(null);
    }

    //on envoie seulement les champs modifies, telephone vide = null pour l'effacer
    function changements(u: MyProfileWithMemberships): ModifProfil {
		const modif: ModifProfil = {};
		const prenom = champs.prenom.trim();
		const nom = champs.nom.trim();
		const pseudo = champs.pseudo.trim().toLowerCase();
		const telephone = champs.tel.trim();
		if (prenom !== u.firstName)
			modif.firstName = prenom;
		if (nom !== u.lastName)
			modif.lastName = nom;
		if (pseudo !== u.pseudo)
			modif.pseudo = pseudo;
		if (telephone !== (u.phone ?? ''))
			modif.phone = telephone === '' ? null : telephone;
		return modif;
	}

    //verifie les champs avant l'envoi
    function valider(modif: ModifProfil): Erreurs {
		const e: Erreurs = {};
		if (champs.prenom.trim() === '')
			e.prenom = t('inscription.erreurObligatoire');
		else if (champs.prenom.trim().length > NOM_MAX_LEN)
			e.prenom = t('inscription.erreurTropLong', { max: NOM_MAX_LEN });
		if (champs.nom.trim() === '')
			e.nom = t('inscription.erreurObligatoire');
		else if (champs.nom.trim().length > NOM_MAX_LEN)
			e.nom = t('inscription.erreurTropLong', {max : NOM_MAX_LEN});
		if (modif.pseudo !== undefined) {
			if (modif.pseudo.length === 0 || modif.pseudo.length > PSEUDO_MAX_LEN || !PSEUDO_PATTERN.test(modif.pseudo))
				e.pseudo = t('inscription.erreurPseudo');
			else if (modif.pseudo.startsWith(OAUTH_PSEUDO_PREFIX))
				e.pseudo = t('inscription.erreurPseudo42');
		}
		if (modif.phone && !telephoneValide(modif.phone)) {
			e.tel = t('compte.informations.erreurTelephone');
		}
		return e;
	}
    async function enregistrer(e: FormEvent) {
		e.preventDefault();
		if (!user || envoi)
			return;
		const modif = changements(user);
		const trouvees = valider(modif);
		if (Object.keys(trouvees).length > 0) {
			setErreurs(trouvees);
			return;
		}
		if (Object.keys(modif).length === 0) {
			setMessage({ variante: 'succes', texte: t('compte.informations.aucunChangement') });
			return;
		}
		setEnvoi(true);
		setMessage(null);
		try {
			const profil = await updateMe(modif);
			setChamps(depuisProfil(profil));
			//recharge la session pour mettre a jour le nom dans l'en-tete
			await connect();
			setMessage({ variante: 'succes', texte: t('compte.informations.succes') });
		} catch (err) {
			if (err instanceof ApiError && err.status === 409)
				setErreurs({ pseudo: t('inscription.erreurPseudoUtilise') });
			else if (err instanceof ApiError && err.status === 400 && err.message.includes('phone'))
				setErreurs({ tel: t('compte.informations.erreurTelephone') });
			else
				setMessage({ variante: 'erreur', texte: t('compte.informations.erreur') });
		} finally {
			setEnvoi(false);
		}
	}

    return (
		<section className={styles.contenu}>
			<h1 className="typo-titre-1">{t('compte.informations.titre')}</h1>

			{message && <Notification variante={message.variante}>{message.texte}</Notification>}

			<form className={styles.formulaire} onSubmit={(e) => void enregistrer(e)} noValidate>
				<div className={styles.ligne}>
					<ChampSaisie
						libelle={t('inscription.prenom')}
						autoComplete="given-name"
						value={champs.prenom}
						onChange={(e) => modifier('prenom', e.target.value)}
						erreur={erreurs.prenom}
					/>
					<ChampSaisie
						libelle={t('inscription.nom')}
						autoComplete="family-name"
						value={champs.nom}
						onChange={(e) => modifier('nom', e.target.value)}
						erreur={erreurs.nom}
					/>
				</div>
				<ChampSaisie
					libelle={t('inscription.pseudo')}
					autoComplete="username"
					aide={t('inscription.pseudoAide')}
					value={champs.pseudo}
					onChange={(e) => modifier('pseudo', e.target.value)}
					erreur={erreurs.pseudo}
				/>
				<ChampSaisie
					libelle={t('compte.informations.telephone')}
					type="tel"
					autoComplete="tel"
					aide={t('compte.informations.telephoneAide')}
					value={champs.tel}
					onChange={(e) => modifier('tel', e.target.value)}
					erreur={erreurs.tel}
				/>
				<Bouton type="submit" className={styles.action} disabled={envoi}>
					{envoi ? t('compte.informations.envoi') : t('compte.informations.enregistrer')}
				</Bouton>
			</form>

			<div className={styles.bloc}>
				<dl className={styles.lectureSeule}>
					<LigneInfo libelle={t('inscription.email')} valeur={user.email} />
					<LigneInfo libelle={t('inscription.dateNaissance')} valeur={dateNaissance.format(new Date(user.birthDate))} />
				</dl>
				<p className={`${styles.secondaire} typo-texte-petit`}>{t('compte.informations.nonModifiable')}</p>
			</div>
		</section>
	);
}