import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MyProfileWithMemberships } from '@transcendence/shared';
import { ApiError, request } from '@/lib/api';
import { SessionProvider } from './SessionProvider';
import { useSession } from './contexte';
import { socket } from '@/lib/socket';

// On garde la vraie classe ApiError, on ne remplace que request (le fetch).
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  request: vi.fn(),
}));

// fausse socket : on retient les fonctions posees avec on(), pour pouvoir les declencher
const ecouteurs = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>());
vi.mock('@/lib/socket', () => ({
  socket: {
    connect: vi.fn(),
    disconnect: vi.fn(),
    on: vi.fn((nom: string, f: (...args: unknown[]) => void) => { ecouteurs.set(nom, f); }),
    off: vi.fn((nom: string) => { ecouteurs.delete(nom); }),
  },
}));

const joueur: MyProfileWithMemberships = {
  id: 'user-1',
  email: 'joueur@exemple.ch',
  pseudo: 'joueur',
  firstName: 'Jean',
  lastName: 'Dupont',
  phone: null,
  birthDate: '1990-01-01T00:00:00.000Z',
  role: 'USER',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
  hasPassword: true,
  memberships: [{ casinoId: 'casino-1', casinoName: 'Casino du lac', role: 'FLOOR' }],
};

// Un petit composant qui lit la session et l'affiche, pour pouvoir
// vérifier ce que le Provider met dans la boîte.
function Lecteur() {
  const { user, load, connect, disconnect } = useSession();
  return (
    <>
      <p>{load ? 'chargement' : 'chargé'}</p>
      <p>{user ? `connecté : ${user.pseudo}` : 'déconnecté'}</p>
      <p>{user ? `memberships : ${user.memberships.length}` : ''}</p>
      <button onClick={() => connect().catch(() => {})}>connect</button>
      <button onClick={() => disconnect().catch(() => {})}>disconnect</button>
    </>
  );
}

function renderProvider() {
  return render(
    <SessionProvider>
      <Lecteur />
    </SessionProvider>,
  );
}

// Déclenche un événement de la fausse socket. L'écouteur est posé par un useEffect,
// qui peut passer APRÈS le rendu de « connecté : joueur » : on attend donc qu'il existe.
// S'il n'apparaît jamais, le test échoue clairement au lieu de ne rien faire en silence.
async function declencher(nom: string, ...args: unknown[]) {
  await waitFor(() => expect(ecouteurs.has(nom), `écouteur socket « ${nom} » jamais posé`).toBe(true));
  act(() => ecouteurs.get(nom)!(...args));
}

// Une promesse qu'on résout à la main, pour observer l'état "pendant" la requête.
function promesseEnAttente<T>() {
  let resoudre!: (valeur: T) => void;
  const promesse = new Promise<T>((r) => (resoudre = r));
  return { promesse, resoudre };
}

describe('SessionProvider', () => {
  beforeEach(() => {
    vi.mocked(request).mockReset();
  });

  describe('au démarrage', () => {
    it('appelle GET /users/me', async () => {
      vi.mocked(request).mockResolvedValue(joueur);
      renderProvider();

      await screen.findByText('chargé');
      expect(request).toHaveBeenCalledWith('GET', '/users/me');
    });

    it('est en chargement tant que /users/me n\'a pas répondu', async () => {
      const { promesse, resoudre } = promesseEnAttente<MyProfileWithMemberships>();
      vi.mocked(request).mockReturnValue(promesse);
      renderProvider();

      expect(screen.getByText('chargement')).toBeInTheDocument();
      expect(screen.getByText('déconnecté')).toBeInTheDocument();

      resoudre(joueur);
      expect(await screen.findByText('chargé')).toBeInTheDocument();
    });

    it("garde l'utilisateur si /users/me répond 200", async () => {
      vi.mocked(request).mockResolvedValue(joueur);
      renderProvider();

      expect(await screen.findByText('connecté : joueur')).toBeInTheDocument();
      expect(screen.getByText('chargé')).toBeInTheDocument();
    });

    it("n'a pas d'utilisateur si /users/me répond 401", async () => {
      vi.mocked(request).mockRejectedValue(new ApiError(401, 'Unauthorized'));
      renderProvider();

      expect(await screen.findByText('chargé')).toBeInTheDocument();
      expect(screen.getByText('déconnecté')).toBeInTheDocument();
    });

    it("n'a pas d'utilisateur si le back est injoignable", async () => {
      vi.mocked(request).mockRejectedValue(new TypeError('Failed to fetch'));
      renderProvider();

      expect(await screen.findByText('chargé')).toBeInTheDocument();
      expect(screen.getByText('déconnecté')).toBeInTheDocument();
    });
  });

  describe('connect', () => {
    it('redemande GET /users/me et enregistre l\'utilisateur avec ses memberships', async () => {
      vi.mocked(request)
        .mockRejectedValueOnce(new ApiError(401, 'Unauthorized')) // démarrage : pas connecté
        .mockResolvedValueOnce(joueur); // connect() après le login
      renderProvider();
      await screen.findByText('déconnecté');

      await userEvent.click(screen.getByRole('button', { name: 'connect' }));

      expect(await screen.findByText('connecté : joueur')).toBeInTheDocument();
      expect(screen.getByText('memberships : 1')).toBeInTheDocument();
      expect(request).toHaveBeenCalledTimes(2);
      expect(request).toHaveBeenNthCalledWith(2, 'GET', '/users/me');
    });

    it('reste déconnecté si /users/me échoue pendant connect', async () => {
      vi.mocked(request).mockRejectedValue(new ApiError(401, 'Unauthorized'));
      renderProvider();
      await screen.findByText('chargé');

      await userEvent.click(screen.getByRole('button', { name: 'connect' }));

      await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      expect(screen.getByText('déconnecté')).toBeInTheDocument();
    });
  });

  describe('disconnect', () => {
    it("appelle POST /auth/logout et vide l'utilisateur", async () => {
      vi.mocked(request).mockResolvedValueOnce(joueur).mockResolvedValueOnce(undefined);
      renderProvider();
      await screen.findByText('connecté : joueur');

      await userEvent.click(screen.getByRole('button', { name: 'disconnect' }));

      expect(request).toHaveBeenLastCalledWith('POST', '/auth/logout');
      expect(await screen.findByText('déconnecté')).toBeInTheDocument();
    });

    it("vide l'utilisateur même si /auth/logout échoue", async () => {
      vi.mocked(request)
        .mockResolvedValueOnce(joueur)
        .mockRejectedValueOnce(new TypeError('Failed to fetch'));
      renderProvider();
      await screen.findByText('connecté : joueur');

      await userEvent.click(screen.getByRole('button', { name: 'disconnect' }));

      await waitFor(() => expect(screen.getByText('déconnecté')).toBeInTheDocument());
    });
  });

  describe('socket', () => {
    beforeEach(() => {
      ecouteurs.clear();
      vi.mocked(socket.connect).mockClear();
      vi.mocked(socket.disconnect).mockClear();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('se connecte quand un utilisateur est chargé', async () => {
      vi.mocked(request).mockResolvedValue(joueur);
      renderProvider();

      await screen.findByText('connecté : joueur');
      // la connexion part d'un useEffect, qui peut passer juste après le rendu
      await waitFor(() => expect(socket.connect).toHaveBeenCalledTimes(1));
    });

    it('ne se connecte pas sans utilisateur', async () => {
      vi.mocked(request).mockRejectedValue(new ApiError(401, 'Unauthorized'));
      renderProvider();

      await screen.findByText('chargé');
      expect(socket.connect).not.toHaveBeenCalled();
    });

    it('se déconnecte au logout', async () => {
      vi.mocked(request).mockResolvedValueOnce(joueur).mockResolvedValueOnce(undefined);
      renderProvider();
      await screen.findByText('connecté : joueur');

      await userEvent.click(screen.getByRole('button', { name: 'disconnect' }));

      expect(await screen.findByText('déconnecté')).toBeInTheDocument();
      expect(socket.disconnect).toHaveBeenCalled();
    });

    it('ne rebranche pas la socket quand connect() recharge le même utilisateur', async () => {
      vi.mocked(request).mockResolvedValue(joueur);
      renderProvider();
      await screen.findByText('connecté : joueur');

      await userEvent.click(screen.getByRole('button', { name: 'connect' }));

      await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      expect(socket.connect).toHaveBeenCalledTimes(1);
      expect(socket.disconnect).not.toHaveBeenCalled();
    });

    it('vide la session si le serveur coupe et que la session est finie (401)', async () => {
      vi.mocked(request)
        .mockResolvedValueOnce(joueur)
        .mockRejectedValueOnce(new ApiError(401, 'Unauthorized'));
      renderProvider();
      await screen.findByText('connecté : joueur');

      await declencher('disconnect', 'io server disconnect');

      expect(await screen.findByText('déconnecté')).toBeInTheDocument();
      expect(request).toHaveBeenLastCalledWith('GET', '/users/me');
    });

    it('garde la session si seul le réseau coupe', async () => {
      vi.mocked(request).mockResolvedValue(joueur);
      renderProvider();
      await screen.findByText('connecté : joueur');

      await declencher('disconnect', 'transport close');

      expect(screen.getByText('connecté : joueur')).toBeInTheDocument();
    });

    it('vide la session si le serveur refuse et que la session est finie (401)', async () => {
      vi.mocked(request)
        .mockResolvedValueOnce(joueur)
        .mockRejectedValueOnce(new ApiError(401, 'Unauthorized'));
      renderProvider();
      await screen.findByText('connecté : joueur');

      await declencher('connect_error', new Error('unauthorized'));

      expect(await screen.findByText('déconnecté')).toBeInTheDocument();
    });

    it('garde la session et rebranche plus tard si la session est encore valable', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.mocked(request).mockResolvedValue(joueur);
      renderProvider();
      await screen.findByText('connecté : joueur');

      // ex : base indisponible pendant la reconnexion
      await declencher('connect_error', new Error('unauthorized'));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      expect(screen.getByText('connecté : joueur')).toBeInTheDocument();

      act(() => { vi.advanceTimersByTime(5000); });
      expect(socket.connect).toHaveBeenCalledTimes(2);
    });

    it('garde la session si /users/me echoue sans 401 (serveur injoignable)', async () => {
      vi.mocked(request)
        .mockResolvedValueOnce(joueur)
        .mockRejectedValueOnce(new TypeError('Failed to fetch'));
      renderProvider();
      await screen.findByText('connecté : joueur');

      await declencher('disconnect', 'io server disconnect');

      await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      expect(screen.getByText('connecté : joueur')).toBeInTheDocument();
    });
  });
});

describe('useSession', () => {
  it('lance une erreur claire si utilisé hors du SessionProvider', () => {
    // React affiche l'erreur dans la console : on la coupe pour garder la sortie lisible.
    const console = vi.spyOn(globalThis.console, 'error').mockImplementation(() => {});

    expect(() => render(<Lecteur />)).toThrow(/SessionProvider/);

    console.mockRestore();
  });
});
