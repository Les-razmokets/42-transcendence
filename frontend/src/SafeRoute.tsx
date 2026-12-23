import { Navigate, Outlet, useLocation } from "react-router";
import { useSession } from "./lib/session/contexte";

//protege les pages, il faut etre connecte pour passer
export function SafeRoute() {
    const { user, load, sortieVolontaire } = useSession();
    const location = useLocation();

    //on attend la reponse du serveur avant de rediriger
    if (load)
        return null;
    //pas connecte = login, on garde la page demandee sauf si deconnexion volontaire
    if (!user)
        return <Navigate to="/login" state={sortieVolontaire ? null : {from: location.pathname}} replace />;
    return <Outlet/>
}
