import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { ExportMyProfileComplete, MyProfileWithMemberships } from '@transcendence/shared';
import '@/lib/i18n';
import { currentUserMock } from '@/lib/mocks/session';
import { ParametresPage } from './ParametresPage';
import { deleteMe, exportMe } from '../api';

vi.mock('../api', () => ({ exportMe: vi.fn(), deleteMe: vi.fn() }));

let utilisateur: MyProfileWithMemberships = currentUserMock;
const disconnect = vi.fn();
vi.mock('@/lib/session/contexte', () => ({
  useSession: () => ({ user: utilisateur, load: false, connect: vi.fn(), disconnect }),
}));

// jsdom ne connait pas showModal() / close() de <dialog> : on les imite, comme dans Modale.test.tsx
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close = function () {
  if (!this.hasAttribute('open'))
    return;
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
};

// la page /login factice permet de vérifier la redirection après la suppression
function afficher() {
  return render(
    <MemoryRouter initialEntries={['/account/parametres']}>
      <Routes>
        <Route path="/account/parametres" element={<ParametresPage />} />
        <Route path="/login" element={<p>Page connexion</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

const donnees = { ...currentUserMock, reservations: [] } as ExportMyProfileComplete;

beforeEach(() => {
  utilisateur = currentUserMock;
  vi.mocked(exportMe).mockReset().mockResolvedValue(donnees);
  vi.mocked(deleteMe).mockReset().mockResolvedValue(undefined);
  disconnect.mockReset().mockResolvedValue(undefined);
  // jsdom n'a pas URL.createObjectURL, et un clic sur un lien de téléchargement n'y fait rien d'utile
  URL.createObjectURL = vi.fn(() => 'blob:faux');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ParametresPage', () => {
  it('affiche les trois blocs : langue, données et suppression', () => {
    afficher();

    expect(screen.getByRole('heading', { name: 'Paramètres', level: 1 })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Langue' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Télécharger mes données' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Supprimer mon compte' })).toBeInTheDocument();
  });

  it('télécharge l’export JSON sous un nom daté', async () => {
    // on retient le nom du fichier au lieu de laisser jsdom « naviguer »
    let nom = '';
    const clic = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      nom = this.download;
    });
    afficher();

    await userEvent.click(screen.getByRole('button', { name: 'Télécharger mes données' }));

    expect(exportMe).toHaveBeenCalled();
    expect(clic).toHaveBeenCalled();
    expect(nom).toMatch(/^floor-my-data-\d{4}-\d{2}-\d{2}\.json$/);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:faux');
  });

  it('affiche une erreur si l’export échoue', async () => {
    vi.mocked(exportMe).mockRejectedValue(new Error('réseau'));
    afficher();

    await userEvent.click(screen.getByRole('button', { name: 'Télécharger mes données' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Le téléchargement a échoué, réessaie plus tard.');
  });

  it('ouvre la fenêtre de suppression, puis déconnecte et renvoie vers /login une fois supprimé', async () => {
    const user = userEvent.setup();
    afficher();

    await user.click(screen.getByRole('button', { name: 'Supprimer mon compte' }));
    expect(screen.getByRole('heading', { name: 'Supprimer ton compte ?' })).toBeInTheDocument();

    await user.type(screen.getByLabelText('Confirme avec ton mot de passe'), 'MotDePasse1!');
    await user.click(screen.getByRole('button', { name: 'Supprimer définitivement' }));

    expect(deleteMe).toHaveBeenCalledWith('MotDePasse1!');
    expect(disconnect).toHaveBeenCalled();
    expect(await screen.findByText('Page connexion')).toBeInTheDocument();
  });

  it('compte 42 : la fenêtre ne demande pas de mot de passe', async () => {
    utilisateur = { ...currentUserMock, hasPassword: false };
    afficher();

    await userEvent.click(screen.getByRole('button', { name: 'Supprimer mon compte' }));

    expect(screen.queryByLabelText('Confirme avec ton mot de passe')).toBeNull();
  });
});
