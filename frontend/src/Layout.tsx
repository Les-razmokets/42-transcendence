import { Outlet, useLocation, useMatches, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { EnTeteLobby, EnTeteTable } from "./design-system/composites/EnTete";
import { useSession } from "./lib/session/contexte";
import styles from "./Layout.module.css";
import { LiensLegaux } from "./features/legal/LiensLegaux";

// une route peut se déclarer « écran de navigation » sur téléphone (handle dans Routes.tsx) :
// l'en-tête montre alors son titre et une flèche retour, au lieu du logo
type EcranMobile = {
    titre: string;
    details: string;
    retour: string;
};

//check si la route a un handle pour l'ecran mobile (titre, retour)
function estEcranMobile(handle: unknown): handle is EcranMobile {
    return typeof handle === 'object' && handle !== null && 'titre' in handle && 'retour' in handle;
}

//layout de base (entete + liens legaux) pour les routes mises dedans dans Routes
export function Layout() {
    const { user } = useSession();
    const { t } = useTranslation();
    const navigate = useNavigate();
    // Mon compte a déjà ses liens légaux dans son menu : pas de pied de page en double
    const surCompte = useLocation().pathname.startsWith('/account');
    // la route la plus profonde qui se déclare écran mobile, s'il y en a une
    const ecran = useMatches().map((m) => m.handle).filter(estEcranMobile).at(-1);

    // SafeRoute garantit déjà user, mais TypeScript ne le sait pas
    if (!user)
        return null;

    const nom = `${user.firstName} ${user.lastName}`;
    const enTeteLobby = <EnTeteLobby userName={nom} libelleAccount={t('entete.monCompte')} />;

    return (
        <>
            {ecran ? (
                <>
                    <div className={styles.ordinateur}>{enTeteLobby}</div>
                    <div className={styles.telephone}>
                        <EnTeteTable
                            userName={nom}
                            libelleAccount={t('entete.monCompte')}
                            titre={t(ecran.titre)}
                            details={t(ecran.details)}
                            libelleReturn={t('compte.menu.retour')}
                            onRetour={() => navigate(ecran.retour)}
                        />
                    </div>
                </>
            ) : enTeteLobby}
            <main>
                <Outlet />
            </main>
            {!surCompte && <LiensLegaux />}
        </>
    );
}
