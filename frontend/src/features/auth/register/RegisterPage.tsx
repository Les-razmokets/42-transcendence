import { useState, type SubmitEvent } from "react";
import { Link, useNavigate } from "react-router";
import { useTranslation, Trans } from "react-i18next";
import { Logo, Bandes, ChampSaisie, Bouton, Notification } from "@/design-system";
import { ApiError } from "@/lib/api";
import { SelecteurLangue } from "@/lib/SelecteurLangue";
import { inscription, type DonneeInscription } from "../api";
import { estMajeur, NOM_MAX_LEN, isEmail, isValideDate } from "../validation";
import { OAUTH_PSEUDO_PREFIX, PSEUDO_MAX_LEN, PSEUDO_PATTERN } from "@transcendence/shared";
import styles from "../Auth.module.css";

//un message d'erreur possible par champ, Partial = aucun n'est obligatoire
type Erreurs = Partial<Record<keyof DonneeInscription | 'confirmation', string>>;

//mot de passe : 8 a 128 caracteres avec minuscule, majuscule, chiffre et caractere special
const REGEX_MOT_DE_PASSE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[-#!$@£%^&*()_+|~=`{}[\]:";'<>?,./\\ ]).{8,128}$/;



//page d'inscription : on verifie les champs cote front puis on envoie au serveur
export function RegisterPage() {
    const { t } = useTranslation();
    const navigate = useNavigate();

    const [champs, setChamps] = useState<DonneeInscription>({
        prenom: '', nom: '', pseudo: '', email: '', motDePasse: '', dateNaissance: '',
    });
    const [confirmation, setConfirmation] = useState('');
    const [erreurs, setErreurs] = useState<Erreurs>({});
    const [erreurServeur, setErreurServeur] = useState<string | null>(null);
    const [envoi, setEnvoi] = useState(false);

    //change un seul champ et garde les autres
    function modifier(cle: keyof DonneeInscription, valeur: string) {
        setChamps({ ...champs, [cle]: valeur });
    }

    //renvoie les erreurs, objet vide = tout est bon (le serveur reverifie de son cote)
    function valider(): Erreurs {
        const e: Erreurs = {};

        const prenom = champs.prenom.trim();
        if (!prenom)
            e.prenom = t('inscription.erreurObligatoire');
        else if (prenom.length > NOM_MAX_LEN)
            e.prenom = t('inscription.erreurTropLong', { max: NOM_MAX_LEN });

        const nom = champs.nom.trim();
        if (!nom)
            e.nom = t('inscription.erreurObligatoire');
        else if (nom.length > NOM_MAX_LEN)
            e.nom = t('inscription.erreurTropLong', { max: NOM_MAX_LEN });

        const pseudo = champs.pseudo.trim().toLowerCase();
        if (pseudo.length > PSEUDO_MAX_LEN || !PSEUDO_PATTERN.test(pseudo))
            e.pseudo = t('inscription.erreurPseudo');
        else if (pseudo.startsWith(OAUTH_PSEUDO_PREFIX))
            e.pseudo = t('inscription.erreurPseudo42');

        if (!isEmail(champs.email))
            e.email = t('inscription.erreurEmail');

        if (!REGEX_MOT_DE_PASSE.test(champs.motDePasse))
            e.motDePasse = t('inscription.erreurMotDePasse');
        if (confirmation !== champs.motDePasse)
            e.confirmation = t('inscription.erreurConfirmation');

        if (!champs.dateNaissance)
            e.dateNaissance = t('inscription.erreurObligatoire');
        else if (!isValideDate(champs.dateNaissance))
            e.dateNaissance = t('inscription.erreurDateInvalide');
        else if (!estMajeur(champs.dateNaissance))
            e.dateNaissance = t('inscription.erreurAge');

        return e;
    }

    //preventDefault empeche le rechargement de la page, on s'arrete s'il y a des erreurs
    async function envoyer(ev: SubmitEvent<HTMLFormElement>) {
        ev.preventDefault();
        setErreurServeur(null);

        const e = valider();
        setErreurs(e);
        if (Object.keys(e).length > 0)
            return;

        setEnvoi(true);
        try {
            await inscription(champs);
            navigate('/login', { state: { inscrit: true } });
        } catch (err) {
            //409 = pseudo ou email deja pris, 429 = trop d'essais, 400 = donnees refusees
            if (err instanceof ApiError && err.status === 409) {
                if (err.message.startsWith('Pseudo'))
                    setErreurs({ pseudo: t('inscription.erreurPseudoUtilise')});
                else
                    setErreurs({ email: t('inscription.erreurEmailUtilise') });
            }
            else if (err instanceof ApiError && err.status === 429)
                setErreurServeur(t('inscription.erreurTropDeTentatives'));
            else if (err instanceof ApiError && err.status === 400) {
                if (err.message.includes('email'))
                    setErreurs({email: t('inscription.erreurEmail')});
                else
                    setErreurServeur(t('inscription.erreurDonnees'));
            }
            else
                setErreurServeur(t('inscription.erreurServeur'));
        } finally {
            setEnvoi(false);
        }
    }

    return (
        <div className={styles.page}>
            <div className={styles.langue}>
                <SelecteurLangue/>
            </div>
            {/* noValidate : on affiche nos erreurs et pas celles du navigateur */}
            <form className={styles.formulaire} onSubmit={envoyer} noValidate>
                <Logo taille="xl"/>
                <Bandes variante="epaisse"/>

                <div className={styles.entete}>
                    <h1 className="typo-titre-2">{t('inscription.titre')}</h1>
                    <p className={`${styles.secondaire} typo-texte-petit`}>{t('inscription.sousTitre')}</p>
                </div>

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
                <ChampSaisie
                    libelle={t('inscription.pseudo')}
                    autoComplete="username"
                    aide={t('inscription.pseudoAide')}
                    value={champs.pseudo}
                    onChange={(e) => modifier('pseudo', e.target.value)}
                    erreur={erreurs.pseudo}
                />
                <ChampSaisie
                    libelle={t('inscription.email')}
                    type="email"
                    autoComplete="email"
                    placeholder={t('connexion.emailIndication')}
                    value={champs.email}
                    onChange={(e) => modifier('email', e.target.value)}
                    erreur={erreurs.email}
                />
                <ChampSaisie
                    libelle={t('inscription.motDePasse')}
                    type="password"
                    autoComplete="new-password"
                    aide={t('inscription.motDePasseAide')}
                    value={champs.motDePasse}
                    onChange={(e) => modifier('motDePasse', e.target.value)}
                    erreur={erreurs.motDePasse}
                />
                <ChampSaisie
                    libelle={t('inscription.confirmation')}
                    type="password"
                    autoComplete="new-password"
                    value={confirmation}
                    onChange={(e) => setConfirmation(e.target.value)}
                    erreur={erreurs.confirmation}
                />
                <ChampSaisie
                    libelle={t('inscription.dateNaissance')}
                    type="date"
                    autoComplete="bday"
                    value={champs.dateNaissance}
                    onChange={(e) => modifier('dateNaissance', e.target.value)}
                    erreur={erreurs.dateNaissance}
                />

                {erreurServeur && <Notification variante="erreur">{erreurServeur}</Notification>}

                <Bouton type="submit" disabled={envoi} className={styles.large}>
                    {envoi ? t('inscription.enCours') : t('inscription.creer')}
                </Bouton>

                <p className={`${styles.secondaire} typo-legende`}>{t('inscription.conditions')}</p>

                <p className={`${styles.secondaire} typo-legende`}>
                    <Trans
                        i18nKey="legal.acceptation"
                        components={{
                            conditions: <Link to="/terms" target="_blank" className={styles.lien} />,
                            confidentialite: <Link to="/privacy" target="_blank" className={styles.lien} />,
                        }}
                    />
                </p>

                <p className={`${styles.secondaire} typo-texte-petit`}>
                    {t('inscription.dejaCompte')}{' '}
                    <Link to="/login" className={styles.lien}>{t('inscription.seConnecter')}</Link>
                </p>
            </form>
        </div>
    );
}
