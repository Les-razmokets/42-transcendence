import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import '@/lib/i18n';
import type { MyProfileWithMemberships, PublicCasino } from '@transcendence/shared';
import { ApiError } from '@/lib/api';
import { currentUserMock } from '@/lib/mocks/session';
import { AdminCasinosPage } from './AdminCasinosPage';
import { createCasino, deleteCasino, getCasinos } from './api';

vi.mock('./api', () => ({
  getCasinos: vi.fn(),
  createCasino: vi.fn(),
  deleteCasino: vi.fn(),
}));

// faux utilisateur connecte, modifiable test par test
let utilisateur: MyProfileWithMemberships = currentUserMock;
vi.mock('@/lib/session/contexte', () => ({
  useSession: () => ({ user: utilisateur, load: false, connect: vi.fn(), disconnect: vi.fn() }),
}));

// jsdom ne connait pas showModal() / close() de <dialog> : on les imite
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close = function () {
  if (!this.hasAttribute('open'))
    return;
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
};

const admin: MyProfileWithMemberships = { ...currentUserMock, role: 'ADMIN' };

const lac: PublicCasino = { id: 'casino-1', name: 'Casino du Lac', city: 'Lausanne', address: 'Quai 1' };
const alpes: PublicCasino = { id: 'casino-2', name: 'Casino des Alpes', city: 'Sion', address: 'Rue 2' };

function renderPage() {
  return render(
    <MemoryRouter>
      <AdminCasinosPage />
    </MemoryRouter>,
  );
}

describe('AdminCasinosPage', () => {
  beforeEach(() => {
    vi.mocked(getCasinos).mockReset().mockResolvedValue([lac, alpes]);
    vi.mocked(createCasino).mockReset();
    vi.mocked(deleteCasino).mockReset();
    utilisateur = admin;
  });

  it("refuse l'acces a un compte non ADMIN, sans appeler le serveur", () => {
    utilisateur = currentUserMock;   // OWNER d'un casino, mais pas ADMIN
    renderPage();

    expect(screen.getByText("Tu n'as pas accès à cette page.")).toBeInTheDocument();
    expect(getCasinos).not.toHaveBeenCalled();
  });

  it("liste les casinos, avec un lien vers l'admin de chacun", async () => {
    renderPage();

    expect(await screen.findByRole('link', { name: 'Casino du Lac' }))
      .toHaveAttribute('href', '/admin/casinos/casino-1');
    expect(screen.getByText('Quai 1, Lausanne')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Casino des Alpes' })).toBeInTheDocument();
  });

  it("affiche un message quand il n'y a aucun casino", async () => {
    vi.mocked(getCasinos).mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText("Aucun casino pour l'instant.")).toBeInTheDocument();
  });

  it('affiche une erreur si le chargement echoue', async () => {
    vi.mocked(getCasinos).mockRejectedValue(new ApiError(500, 'boom'));
    renderPage();

    expect(await screen.findByText('Impossible de charger les casinos.')).toBeInTheDocument();
  });

  describe('creation', () => {
    it('cree un casino (champs nettoyes) et propose d ajouter un proprietaire', async () => {
      const nouveau = { id: 'casino-3', name: 'Casino Neuf', city: 'Genève', address: 'Rue 3' };
      vi.mocked(createCasino).mockResolvedValue({
        ...nouveau,
        createdAt: '2026-12-13T10:00:00.000Z',
        updatedAt: '2026-12-13T10:00:00.000Z',
        deletedAt: null,
      });
      renderPage();
      await screen.findByText('Casino du Lac');
      const user = userEvent.setup();

      await user.type(screen.getByLabelText('Nom'), '  Casino Neuf ');
      await user.type(screen.getByLabelText('Ville'), 'Genève');
      await user.type(screen.getByLabelText('Adresse'), 'Rue 3');
      await user.click(screen.getByRole('button', { name: 'Créer le casino' }));

      expect(createCasino).toHaveBeenCalledWith({ name: 'Casino Neuf', city: 'Genève', address: 'Rue 3' });
      expect(await screen.findByRole('link', { name: 'Casino Neuf' })).toBeInTheDocument();
      expect(screen.getByText(/a été créé/)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Ajouter un propriétaire' }))
        .toHaveAttribute('href', '/admin/casinos/casino-3/members');
      expect(screen.getByLabelText('Nom')).toHaveValue('');
    });

    it("n'envoie rien si un champ est vide (ou ne contient que des espaces)", async () => {
      renderPage();
      await screen.findByText('Casino du Lac');
      const user = userEvent.setup();

      await user.type(screen.getByLabelText('Nom'), 'Casino Neuf');
      await user.type(screen.getByLabelText('Ville'), '   ');
      await user.click(screen.getByRole('button', { name: 'Créer le casino' }));

      expect(await screen.findByText("Remplis le nom, la ville et l'adresse.")).toBeInTheDocument();
      expect(createCasino).not.toHaveBeenCalled();
    });

    it('explique un nom ou une adresse deja pris (409)', async () => {
      vi.mocked(createCasino).mockRejectedValue(new ApiError(409, 'Conflict'));
      renderPage();
      await screen.findByText('Casino du Lac');
      const user = userEvent.setup();

      await user.type(screen.getByLabelText('Nom'), 'Casino du Lac');
      await user.type(screen.getByLabelText('Ville'), 'Lausanne');
      await user.type(screen.getByLabelText('Adresse'), 'Quai 1');
      await user.click(screen.getByRole('button', { name: 'Créer le casino' }));

      expect(await screen.findByText(/déjà utilisé/)).toBeInTheDocument();
    });
  });

  describe('suppression', () => {
    it('supprime un casino apres confirmation', async () => {
      vi.mocked(deleteCasino).mockResolvedValue(undefined);
      renderPage();
      await screen.findByText('Casino du Lac');

      await userEvent.click(screen.getByRole('button', { name: 'Supprimer Casino du Lac' }));
      const modale = screen.getByRole('dialog');
      await userEvent.click(within(modale).getByRole('button', { name: 'Supprimer' }));

      expect(deleteCasino).toHaveBeenCalledWith('casino-1');
      await waitFor(() => expect(screen.queryByText('Casino du Lac')).not.toBeInTheDocument());
      expect(screen.getByText('Casino des Alpes')).toBeInTheDocument();
    });

    it("ne supprime rien si on annule la confirmation", async () => {
      renderPage();
      await screen.findByText('Casino du Lac');

      await userEvent.click(screen.getByRole('button', { name: 'Supprimer Casino du Lac' }));
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Annuler' }));

      expect(deleteCasino).not.toHaveBeenCalled();
      expect(screen.getByText('Casino du Lac')).toBeInTheDocument();
    });

    it('explique un refus : place occupee ou reservation active (409)', async () => {
      vi.mocked(deleteCasino).mockRejectedValue(new ApiError(409, 'Conflict'));
      renderPage();
      await screen.findByText('Casino du Lac');

      await userEvent.click(screen.getByRole('button', { name: 'Supprimer Casino du Lac' }));
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer' }));

      expect(await screen.findByText(/Impossible de supprimer ce casino/)).toBeInTheDocument();
      expect(screen.getByText('Casino du Lac')).toBeInTheDocument();
    });

    it('casino deja supprime ailleurs (404) : message et liste rechargee', async () => {
      vi.mocked(deleteCasino).mockRejectedValue(new ApiError(404, 'Not Found'));
      renderPage();
      await screen.findByText('Casino du Lac');
      vi.mocked(getCasinos).mockResolvedValue([alpes]);   // sur le serveur, le Lac n'existe plus

      await userEvent.click(screen.getByRole('button', { name: 'Supprimer Casino du Lac' }));
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer' }));

      expect(await screen.findByText('Ce casino n\'existe plus. La liste a été mise à jour.')).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByText('Casino du Lac')).not.toBeInTheDocument());
      expect(getCasinos).toHaveBeenCalledTimes(2);
    });
  });
});
