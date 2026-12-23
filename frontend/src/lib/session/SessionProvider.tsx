import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { MyProfileWithMemberships } from "@transcendence/shared";
import { request } from "../api";
import { socket } from "../socket";
import { SessionContext } from './contexte';
import { recupererSession } from "./api";

const DELAI_MIN = 5 * 1000;
const DELAI_MAX = 60 * 1000;

//garde l'utilisateur connecte et le partage a toute l'app via le contexte
export function SessionProvider({ children }: {children: ReactNode}) {
    //user = profil ou null, load = on attend la reponse du serveur,
    //sortieVolontaire = deconnexion faite par l'utilisateur
    const [user, setUser] = useState<MyProfileWithMemberships | null>(null);
    const [load, setLoad] = useState(true);
	const [sortieVolontaire, setSortieVolontaire] = useState(false);

	const connecte = user !== null;

    //au demarrage (une seule fois) on demande au serveur si une session existe
    useEffect(() => {
        recupererSession()
        .then((u) => setUser(u))
        .catch(() => setUser(null))
        .finally(() => setLoad(false))
    }, []);

	useEffect(() => {
		if (!connecte)
			return;
		let annule = false;
		let relance: ReturnType<typeof setTimeout> | undefined;
		let delai = DELAI_MIN;

		function rebrancher() {
			clearTimeout(relance);
			relance = setTimeout(() => socket.connect(), delai);
			delai = Math.min(delai * 2, DELAI_MAX);
		}

		async function verifier() {
			try {
				const session = await recupererSession();
				if (annule)
					return;
				if (session === null)
					setUser(null);
				else
					rebrancher();
			}
			catch {
				if (annule)
					return;
				rebrancher();
			}
		}

		function refus(err: Error) {
			if (err.message === 'unauthorized')
				verifier();
		}

		function coupure(raison: string) {
			if (raison === 'io server disconnect')
				verifier();
		}

		function connexionOk() {
			delai = DELAI_MIN;
		}

		socket.on('connect', connexionOk);
		socket.on('connect_error', refus);
		socket.on('disconnect', coupure);
		socket.connect();

		return () => {
			annule = true;
			clearTimeout(relance);
			socket.off('connect', connexionOk);
			socket.off('connect_error', refus);
			socket.off('disconnect', coupure);
			socket.disconnect();
		};
	},[connecte]);

	//ne verifie pas le mot de passe, relit juste la session apres le login
	const connect = useCallback(async () => {
		const session = await recupererSession();
		setSortieVolontaire(false);
		setUser(session);
		return session;
	}, []);

	//logout cote serveur, on vide user meme si la requete echoue
	async function disconnect() {
		try {
			await request<void>('POST', '/auth/logout');
		}
		catch {
			//logout on peut laisser vide ca catch le truc ou faire un console log
		}
		finally {
			setSortieVolontaire(true);
			setUser(null);
		}
	}

	return (
		<SessionContext.Provider value={{user, load, sortieVolontaire, connect, disconnect}}>
			{children}
		</SessionContext.Provider>
	);
}
