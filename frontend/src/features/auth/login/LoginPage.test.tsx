import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import '@/lib/i18n';
import { ApiError } from '@/lib/api';
import type { MyProfileUser, MyProfileWithMemberships } from '@transcendence/shared';
import { LoginPage } from './LoginPage';
import { login } from '../api';

vi.mock('../api', () => ({ login: vi.fn() }));

// On remplace la session par un faux : le vrai SessionProvider appellerait
// /users/me au montage. `session` est modifiable test par test
// (personne connecté, déjà connecté, en chargement…).
const connect = vi.fn();
let session: { user: MyProfileWithMemberships | null; load: boolean } = { user: null, load: false };
vi.mock('@/lib/session/contexte', () => ({
  useSession: () => ({ ...session, connect, disconnect: vi.fn() }),
}));

const joueur: MyProfileUser = {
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
};

// ce que connect() renvoie : l'utilisateur rechargé depuis /users/me
const joueurConnecte: MyProfileWithMemberships = {
  ...joueur,
  hasPassword: true,
  memberships: [],
};

// un membre du personnel : a acces a l'admin
const floor: MyProfileWithMemberships = {
  ...joueurConnecte,
  memberships: [{ casinoId: 'casino-1', casinoName: 'Casino du Lac', role: 'FLOOR' }],
};

// un admin du site, sans casino : a aussi acces a l'admin
const admin: MyProfileWithMemberships = {
  ...joueurConnecte,
  role: 'ADMIN',
};

function renderLogin(state?: unknown) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: '/login', state }]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<p>Page lobby</p>} />
        <Route path="/account" element={<p>Page compte</p>} />
        <Route path="/admin" element={<p>Page admin</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function remplirEtEnvoyer(email: string, motDePasse: string) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('E-mail'), email);
  await user.type(screen.getByLabelText('Mot de passe'), motDePasse);
  await user.click(screen.getByRole('button', { name: 'Se connecter' }));
}

describe('LoginPage', () => {
  beforeEach(() => {
    vi.mocked(login).mockReset();
    connect.mockReset().mockResolvedValue(joueurConnecte);
    session = { user: null, load: false };
  });

  it('affiche le titre et les champs', () => {
    renderLogin();

    expect(screen.getByRole('heading', { name: 'Connexion' })).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail')).toBeInTheDocument();
    expect(screen.getByLabelText('Mot de passe')).toBeInTheDocument();
  });

  it("n'appelle pas le backend si les champs sont vides", async () => {
    renderLogin();

    await userEvent.click(screen.getByRole('button', { name: 'Se connecter' }));

    expect(screen.getByText('E-mail ou mot de passe incorrect')).toBeInTheDocument();
    expect(login).not.toHaveBeenCalled();
  });

  it('redirige vers le lobby si la connexion réussit', async () => {
    vi.mocked(login).mockResolvedValue(joueur);
    renderLogin();

    await remplirEtEnvoyer('joueur@exemple.ch', 'MotDePasse1!');

    expect(login).toHaveBeenCalledWith('joueur@exemple.ch', 'MotDePasse1!');
    expect(await screen.findByText('Page lobby')).toBeInTheDocument();
  });

  it('recharge la session (connect) après un login réussi', async () => {
    vi.mocked(login).mockResolvedValue(joueur);
    renderLogin();

    await remplirEtEnvoyer('joueur@exemple.ch', 'MotDePasse1!');

    await screen.findByText('Page lobby');
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledWith();
  });

  it("affiche l'erreur générique et ne redirige pas si connect échoue après le login", async () => {
    vi.mocked(login).mockResolvedValue(joueur);
    connect.mockRejectedValue(new TypeError('Failed to fetch'));
    renderLogin();

    await remplirEtEnvoyer('joueur@exemple.ch', 'MotDePasse1!');

    expect(await screen.findByText('Une erreur est survenue, réessaie plus tard.')).toBeInTheDocument();
    expect(screen.queryByText('Page lobby')).not.toBeInTheDocument();
  });


  it("affiche l'erreur générique si la session est vide après le login", async () => {
    vi.mocked(login).mockResolvedValue(joueur);
    connect.mockResolvedValue(null);
    renderLogin();

    await remplirEtEnvoyer('joueur@exemple.ch', 'MotDePasse1!');

    expect(await screen.findByText('Une erreur est survenue, réessaie plus tard.')).toBeInTheDocument();
    expect(screen.queryByText('Page lobby')).not.toBeInTheDocument();
  });

  it("n'enregistre rien dans la session si le login échoue", async () => {
    vi.mocked(login).mockRejectedValue(new ApiError(401, 'Invalid credentials'));
    renderLogin();

    await remplirEtEnvoyer('joueur@exemple.ch', 'mauvais');

    await screen.findByText('E-mail ou mot de passe incorrect');
    expect(connect).not.toHaveBeenCalled();
  });

  it('affiche une erreur si les identifiants sont faux (401)', async () => {
    vi.mocked(login).mockRejectedValue(new ApiError(401, 'Invalid credentials'));
    renderLogin();

    await remplirEtEnvoyer('joueur@exemple.ch', 'mauvais');

    expect(await screen.findByText('E-mail ou mot de passe incorrect')).toBeInTheDocument();
  });

  it('affiche une erreur si trop de tentatives (429)', async () => {
    vi.mocked(login).mockRejectedValue(new ApiError(429, 'Too Many Requests'));
    renderLogin();

    await remplirEtEnvoyer('joueur@exemple.ch', 'mauvais');

    expect(await screen.findByText('Trop de tentatives, réessaie dans une minute.')).toBeInTheDocument();
  });

  describe('retour vers la page demandée (from)', () => {
    it("après le login, renvoie vers la page que SafeRoute avait bloquée", async () => {
      vi.mocked(login).mockResolvedValue(joueur);
      renderLogin({ from: '/account' });

      await remplirEtEnvoyer('joueur@exemple.ch', 'MotDePasse1!');

      expect(await screen.findByText('Page compte')).toBeInTheDocument();
      expect(screen.queryByText('Page lobby')).not.toBeInTheDocument();
    });

    it('sans from, renvoie vers le lobby', async () => {
      vi.mocked(login).mockResolvedValue(joueur);
      renderLogin();

      await remplirEtEnvoyer('joueur@exemple.ch', 'MotDePasse1!');

      expect(await screen.findByText('Page lobby')).toBeInTheDocument();
    });

    it("le personnel arrive sur l'admin", async () => {
      vi.mocked(login).mockResolvedValue(joueur);
      connect.mockResolvedValue(floor);
      renderLogin();

      await remplirEtEnvoyer('joueur@exemple.ch', 'MotDePasse1!');

      expect(await screen.findByText('Page admin')).toBeInTheDocument();
      expect(screen.queryByText('Page lobby')).not.toBeInTheDocument();
    });

    it("un admin du site, meme sans casino, arrive sur l'admin", async () => {
      vi.mocked(login).mockResolvedValue(joueur);
      connect.mockResolvedValue(admin);
      renderLogin();

      await remplirEtEnvoyer('joueur@exemple.ch', 'MotDePasse1!');

      expect(await screen.findByText('Page admin')).toBeInTheDocument();
    });

    it("la page d'origine reste prioritaire, meme pour le personnel", async () => {
      vi.mocked(login).mockResolvedValue(joueur);
      connect.mockResolvedValue(floor);
      renderLogin({ from: '/account' });

      await remplirEtEnvoyer('joueur@exemple.ch', 'MotDePasse1!');

      expect(await screen.findByText('Page compte')).toBeInTheDocument();
      expect(screen.queryByText('Page admin')).not.toBeInTheDocument();
    });

    it("le personnel arrive sur l'admin meme si SafeRoute l'a renvoye depuis le lobby", async () => {
      vi.mocked(login).mockResolvedValue(joueur);
      connect.mockResolvedValue(floor);
      renderLogin({ from: '/' });

      await remplirEtEnvoyer('joueur@exemple.ch', 'MotDePasse1!');

      expect(await screen.findByText('Page admin')).toBeInTheDocument();
    });
  });

  describe('session déjà connue', () => {
    it("n'affiche rien pendant le chargement de la session", () => {
      session = { user: null, load: true };
      renderLogin();

      expect(screen.queryByRole('heading', { name: 'Connexion' })).not.toBeInTheDocument();
      expect(screen.queryByText('Page lobby')).not.toBeInTheDocument();
    });

    it('redirige vers le lobby si on est déjà connecté', () => {
      session = { user: joueurConnecte, load: false };
      renderLogin();

      expect(screen.getByText('Page lobby')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Connexion' })).not.toBeInTheDocument();
    });

    it('redirige vers from si on est déjà connecté', () => {
      session = { user: joueurConnecte, load: false };
      renderLogin({ from: '/account' });

      expect(screen.getByText('Page compte')).toBeInTheDocument();
    });

    it("redirige le personnel deja connecte vers l'admin", () => {
      session = { user: floor, load: false };
      renderLogin();

      expect(screen.getByText('Page admin')).toBeInTheDocument();
    });
  });

  it("affiche « compte créé » quand on arrive depuis l'inscription", () => {
    renderLogin({ inscrit: true });

    expect(screen.getByText('Compte créé, tu peux te connecter.')).toBeInTheDocument();
  });

  it('affiche un message si la connexion avec 42 a échoué (?error=oauth)', () => {
    render(
      <MemoryRouter initialEntries={['/login?error=oauth']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText(/Connexion avec 42 impossible/)).toBeInTheDocument();
  });

  it("n'affiche pas le message 42 sans le paramètre error", () => {
    renderLogin();

    expect(screen.queryByText(/Connexion avec 42 impossible/)).not.toBeInTheDocument();
  });
});
