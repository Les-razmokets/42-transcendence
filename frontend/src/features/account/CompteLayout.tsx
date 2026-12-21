import { Outlet, useNavigate, useMatch } from "react-router";
import { useTranslation } from "react-i18next";
import { NavigationCompte } from "@/design-system/composites/NavigationCompte";
import { useSession } from "@/lib/session/contexte";
import styles from './CompteLayout.module.css';


export function CompteLayout() {
    const {t} = useTranslation();
    const navigate = useNavigate();
    const { user, disconnect} = useSession();
    // vrai sur /account (mes réservations), faux sur les sous-pages
    const accueil = useMatch('/account');

    if (!user)
        return null;

    async function deconnexion() {
        await disconnect();
        navigate('/login');
    }

    return (
        <div className={`${styles.page} ${accueil ? '' : styles.sousPage}`}>
            <aside>
                <NavigationCompte
                    nom={`${user.firstName} ${user.lastName}`}
                    email={user.email}
                    titreMenu={t('entete.monCompte')}
                    liens={[
                        { libelle: t('compte.menu.reservations'), icone: 'ticket', link: '/account'},
                        { libelle: t('compte.menu.informations'), icone: 'profil', link: '/account/informations'},
                        { libelle: t('compte.menu.parametres'), icone: 'reglages', link: '/account/parametres'},
                        { libelle: t('legal.menu.confidentialite'), icone: 'cadenas', link: '/account/privacy'},
                        { libelle: t('legal.menu.conditions'), icone: 'info', link: '/account/terms'},
                    ]}
                    libelleDeconnexion={t('compte.menu.deconnexion')}
                    onDeconnexion={() => void deconnexion()}
                />
            </aside>
            <Outlet />
        </div>
    )
}