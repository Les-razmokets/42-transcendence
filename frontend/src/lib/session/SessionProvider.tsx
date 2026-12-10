import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { MyProfileWithMemberships } from "@transcendence/shared";
import { request } from "../api";
import { socket } from "../socket";
import { SessionContext } from './contexte';

function recupererUser() {
    return request<MyProfileWithMemberships>('GET', '/users/me');
}

export function SessionProvider({ children }: {children: ReactNode}) {
    const [user, setUser] = useState<MyProfileWithMemberships | null>(null);
    const [load, setLoad] = useState(true);

	const connecte = user !== null;

    useEffect(() => {
        recupererUser()
        .then((u) => setUser(u))
        .catch(() => setUser(null))
        .finally(() => setLoad(false))
    }, []);

	useEffect(() => {
		if (!connecte)
			return;

		function refus(err: Error) {
			if (err.message === 'unauthorized')
				setUser(null);
		}

		function coupure(raison: string) {
			if (raison === 'io server disconnect')
				setUser(null);
		}

		socket.on('connect_error', refus);
		socket.on('disconnect', coupure);
		socket.connect();

		return () => {
			socket.off('connect_error', refus);
			socket.off('disconnect', coupure);
			socket.disconnect();
		};
	},[connecte]);

	const connect = useCallback(async () => {
		setUser(await recupererUser());
	}, []);

    async function disconnect() {
        try {
            await request<void>('POST', '/auth/logout');
        } catch {
            //logout on peut laisser vide ca catch le truc ou faire un console log
        } finally {
            setUser(null);
        }
    }

    return (
        <SessionContext.Provider value={{user, load, connect, disconnect}}>
            {children}
        </SessionContext.Provider>
    );
}
