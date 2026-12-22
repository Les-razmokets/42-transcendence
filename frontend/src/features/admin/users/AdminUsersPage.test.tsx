import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import i18n from '@/lib/i18n';
import type { AdminUser, AdminUsersPage as PageUtilisateurs, MyProfileWithMemberships } from '@transcendence/shared';
import { ApiError } from '@/lib/api';
import { currentUserMock } from '@/lib/mocks/session';
import { AdminUsersPage } from './AdminUsersPage';
import { deleteUser, getUsers, updateUser } from './api';

// on garde le vrai module (PAR_PAGE), on ne remplace que les appels au serveur
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  getUsers: vi.fn(),
  updateUser: vi.fn(),
  deleteUser: vi.fn(),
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

// l'admin connecte : meme id que sa ligne "moi" dans la liste
const admin: MyProfileWithMemberships = { ...currentUserMock, role: 'ADMIN' };

// fabrique un compte, en ne precisant que ce qui change
function compte(partiel: Partial<AdminUser> = {}): AdminUser {
  return {
    id: 'u-lea',
    email: 'lea@exemple.ch',
    pseudo: 'lea',
    firstName: 'Lea',
    lastName: 'Martin',
    phone: null,
    birthDate: '1990-01-01T00:00:00.000Z',
    role: 'USER',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    deletedAt: null,
    ...partiel,
  };
}

const lea = compte();
const tom = compte({ id: 'u-tom', email: 'tom@exemple.ch', pseudo: 'tom', firstName: 'Tom', lastName: 'Durand', role: 'ADMIN' });
const moi = compte({ id: admin.id, email: admin.email, pseudo: admin.pseudo, firstName: 'Alex', lastName: 'Martin', role: 'ADMIN' });

// une page de resultats, comme la renvoie le serveur
function pageDe(items: AdminUser[], total = items.length, page = 1): PageUtilisateurs {
  return { items, total, page, limit: 20 };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AdminUsersPage />
    </MemoryRouter>,
  );
}

describe('AdminUsersPage', () => {
  beforeEach(() => {
    vi.mocked(getUsers).mockReset().mockResolvedValue(pageDe([moi, lea, tom]));
    vi.mocked(updateUser).mockReset();
    vi.mocked(deleteUser).mockReset();
    utilisateur = admin;
  });

  describe('liste', () => {
    it("refuse l'acces a un compte non ADMIN, sans appeler le serveur", () => {
      utilisateur = currentUserMock;   // OWNER d'un casino, mais pas ADMIN
      renderPage();

      expect(screen.getByText("Tu n'as pas accès à cette page.")).toBeInTheDocument();
      expect(getUsers).not.toHaveBeenCalled();
    });

    it('affiche les comptes, leur role, le total et (toi)', async () => {
      renderPage();

      expect(await screen.findByText('lea')).toBeInTheDocument();
      expect(screen.getByText('Lea Martin · lea@exemple.ch')).toBeInTheDocument();
      expect(screen.getByText('3 utilisateurs')).toBeInTheDocument();
      expect(screen.getByText(`${admin.pseudo} (toi)`)).toBeInTheDocument();
      expect(screen.getByText('Joueur')).toBeInTheDocument();
      expect(screen.getAllByText('Admin')).toHaveLength(2);   // tom et moi
      expect(getUsers).toHaveBeenCalledWith(1, '');
    });

    it('affiche une erreur si le chargement echoue', async () => {
      vi.mocked(getUsers).mockRejectedValue(new ApiError(500, 'boom'));
      renderPage();

      expect(await screen.findByText('Impossible de charger les utilisateurs.')).toBeInTheDocument();
    });

    it('cherche seulement a la validation, puis Effacer revient a la liste complete', async () => {
      renderPage();
      await screen.findByText('lea');
      const user = userEvent.setup();

      await user.type(screen.getByLabelText('Rechercher (pseudo ou email)'), ' lea ');
      expect(getUsers).toHaveBeenCalledTimes(1);   // pas de requete pendant la frappe

      await user.click(screen.getByRole('button', { name: 'Rechercher' }));
      await waitFor(() => expect(getUsers).toHaveBeenLastCalledWith(1, 'lea'));

      await user.click(screen.getByRole('button', { name: 'Effacer' }));
      await waitFor(() => expect(getUsers).toHaveBeenLastCalledWith(1, ''));
      expect(screen.getByLabelText('Rechercher (pseudo ou email)')).toHaveValue('');
    });

    it('dit quand la recherche ne trouve personne', async () => {
      renderPage();
      await screen.findByText('lea');
      vi.mocked(getUsers).mockResolvedValue(pageDe([]));
      const user = userEvent.setup();

      await user.type(screen.getByLabelText('Rechercher (pseudo ou email)'), 'zzz');
      await user.click(screen.getByRole('button', { name: 'Rechercher' }));

      expect(await screen.findByText('Aucun utilisateur ne correspond à « zzz ».')).toBeInTheDocument();
    });

    it('passe a la page suivante, puis revient', async () => {
      vi.mocked(getUsers).mockResolvedValue(pageDe([lea], 45));   // 45 comptes = 3 pages de 20
      renderPage();

      expect(await screen.findByText('Page 1 sur 3')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Page précédente' })).toBeDisabled();

      await userEvent.click(screen.getByRole('button', { name: 'Page suivante' }));
      expect(await screen.findByText('Page 2 sur 3')).toBeInTheDocument();
      expect(getUsers).toHaveBeenLastCalledWith(2, '');

      await userEvent.click(screen.getByRole('button', { name: 'Page précédente' }));
      expect(await screen.findByText('Page 1 sur 3')).toBeInTheDocument();
    });
  });

  describe('modification', () => {
    it('modifie un compte et met sa ligne a jour', async () => {
      vi.mocked(updateUser).mockResolvedValue({ ...lea, firstName: 'Léa', role: 'ADMIN' });
      renderPage();
      await screen.findByText('lea');
      const user = userEvent.setup();

      await user.click(screen.getByRole('button', { name: 'Modifier lea' }));
      const modale = screen.getByRole('dialog');
      const prenom = within(modale).getByLabelText('Prénom');
      expect(prenom).toHaveValue('Lea');   // pre-rempli

      await user.clear(prenom);
      await user.type(prenom, 'Léa');
      await user.click(within(modale).getByRole('radio', { name: 'Admin' }));
      await user.click(within(modale).getByRole('button', { name: 'Enregistrer' }));

      // telephone vide = null ; le role est envoye pour un autre compte
      expect(updateUser).toHaveBeenCalledWith('u-lea', {
        firstName: 'Léa',
        lastName: 'Martin',
        phone: null,
        role: 'ADMIN',
      });
      expect(await screen.findByText('Léa Martin · lea@exemple.ch')).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it("ne propose pas de changer son propre role, et ne l'envoie pas", async () => {
      vi.mocked(updateUser).mockResolvedValue(moi);
      renderPage();
      await screen.findByText('lea');
      const user = userEvent.setup();

      await user.click(screen.getByRole('button', { name: `Modifier ${admin.pseudo}` }));
      const modale = screen.getByRole('dialog');

      expect(within(modale).queryByRole('radio')).not.toBeInTheDocument();
      expect(within(modale).getByText('Tu ne peux pas changer ton propre rôle.')).toBeInTheDocument();

      await user.click(within(modale).getByRole('button', { name: 'Enregistrer' }));
      expect(updateUser).toHaveBeenCalledWith(admin.id, { firstName: 'Alex', lastName: 'Martin', phone: null });
    });

    it("n'envoie rien si le prenom est vide", async () => {
      renderPage();
      await screen.findByText('lea');
      const user = userEvent.setup();

      await user.click(screen.getByRole('button', { name: 'Modifier lea' }));
      const modale = screen.getByRole('dialog');
      await user.clear(within(modale).getByLabelText('Prénom'));
      await user.click(within(modale).getByRole('button', { name: 'Enregistrer' }));

      expect(await within(modale).findByText('Le prénom et le nom sont obligatoires.')).toBeInTheDocument();
      expect(updateUser).not.toHaveBeenCalled();
    });

    it('garde la modale ouverte et dit que le téléphone est refusé par le serveur (400 sur phone)', async () => {
      vi.mocked(updateUser).mockRejectedValue(new ApiError(400, 'phone must be a valid phone number'));
      renderPage();
      await screen.findByText('lea');
      const user = userEvent.setup();

      await user.click(screen.getByRole('button', { name: 'Modifier lea' }));
      const modale = screen.getByRole('dialog');
      // bien forme pour le front, mais refuse par le serveur (pas un numero suisse)
      await user.type(within(modale).getByLabelText('Téléphone'), '123 456 789');
      await user.click(within(modale).getByRole('button', { name: 'Enregistrer' }));

      expect(await within(modale).findByText('Numéro de téléphone suisse invalide.')).toBeInTheDocument();
      expect(within(modale).queryByText('Informations invalides.')).not.toBeInTheDocument();
      expect(updateUser).toHaveBeenCalled();   // le message vient bien du serveur, pas du front
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('garde le message générique pour un 400 qui ne concerne pas le téléphone', async () => {
      vi.mocked(updateUser).mockRejectedValue(new ApiError(400, 'firstName must be shorter than or equal to 50 characters'));
      renderPage();
      await screen.findByText('lea');
      const user = userEvent.setup();

      await user.click(screen.getByRole('button', { name: 'Modifier lea' }));
      const modale = screen.getByRole('dialog');
      await user.click(within(modale).getByRole('button', { name: 'Enregistrer' }));

      expect(await within(modale).findByText('Informations invalides.')).toBeInTheDocument();
      expect(within(modale).queryByText('Numéro de téléphone suisse invalide.')).not.toBeInTheDocument();
    });

    it.each([
      ['fr', 'Numéro de téléphone suisse invalide.'],
      ['en', 'Invalid Swiss phone number.'],
      ['de', 'Ungültige Schweizer Telefonnummer.'],
    ])('traduit l erreur téléphone (%s)', async (langue, texte) => {
      await i18n.changeLanguage(langue);
      try {
        renderPage();
        await screen.findByText('lea');
        const user = userEvent.setup();
        // libelles pris dans la langue active : seul le message d'erreur est verifie en dur
        const k = (cle: string, options?: Record<string, string>) => i18n.t(`admin.ecranUtilisateurs.${cle}`, options);
        await user.click(screen.getByRole('button', { name: k('modifierQui', { pseudo: 'lea' }) }));
        const modale = screen.getByRole('dialog');
        await user.type(within(modale).getByLabelText(k('telephone')), 'abc');
        await user.click(within(modale).getByRole('button', { name: k('enregistrer') }));

        expect(await within(modale).findByText(texte)).toBeInTheDocument();
      } finally {
        await i18n.changeLanguage('fr');
      }
    });

    describe('téléphone vérifié avant envoi', () => {
      // ouvre la modale de lea et remplace son telephone
      async function saisirTelephone(valeur: string) {
        renderPage();
        await screen.findByText('lea');
        const user = userEvent.setup();
        await user.click(screen.getByRole('button', { name: 'Modifier lea' }));
        const modale = screen.getByRole('dialog');
        const champ = within(modale).getByLabelText('Téléphone');
        await user.clear(champ);
        if (valeur)
          await user.type(champ, valeur);
        await user.click(within(modale).getByRole('button', { name: 'Enregistrer' }));
        return modale;
      }

      it.each([
        ['des lettres', 'abc'],
        ['un tiret', '079-123-45-67'],
        ['trop peu de chiffres', '079 123'],
        ['trop de chiffres', '079 123 45 67 89 01 23'],
      ])("refuse %s sans appeler le serveur, et garde la modale ouverte", async (_, valeur) => {
        const modale = await saisirTelephone(valeur);

        expect(await within(modale).findByText('Numéro de téléphone suisse invalide.')).toBeInTheDocument();
        expect(updateUser).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog')).toBeInTheDocument();
      });

      it.each([
        ['format local', '079 123 45 67'],
        ['format international', '+41 79 123 45 67'],
      ])('envoie un numéro valide (%s)', async (_, valeur) => {
        vi.mocked(updateUser).mockResolvedValue({ ...lea, phone: valeur });
        await saisirTelephone(valeur);

        await waitFor(() => expect(updateUser).toHaveBeenCalledWith('u-lea', expect.objectContaining({ phone: valeur })));
        expect(screen.queryByText('Numéro de téléphone suisse invalide.')).not.toBeInTheDocument();
      });

      it("envoie le numéro sans les espaces autour", async () => {
        vi.mocked(updateUser).mockResolvedValue({ ...lea, phone: '079 123 45 67' });
        await saisirTelephone('  079 123 45 67  ');

        await waitFor(() => expect(updateUser).toHaveBeenCalledWith('u-lea', expect.objectContaining({ phone: '079 123 45 67' })));
      });

      it('accepte un champ vide : le numéro est supprimé (null)', async () => {
        vi.mocked(getUsers).mockResolvedValue(pageDe([moi, { ...lea, phone: '+41791234567' }, tom]));
        vi.mocked(updateUser).mockResolvedValue(lea);
        await saisirTelephone('');

        await waitFor(() => expect(updateUser).toHaveBeenCalledWith('u-lea', expect.objectContaining({ phone: null })));
      });

      it('accepte un champ fait seulement d espaces, comme un champ vide', async () => {
        vi.mocked(updateUser).mockResolvedValue(lea);
        await saisirTelephone('   ');

        await waitFor(() => expect(updateUser).toHaveBeenCalledWith('u-lea', expect.objectContaining({ phone: null })));
      });

      it("efface l'ancienne erreur une fois le numéro corrigé", async () => {
        vi.mocked(updateUser).mockResolvedValue(lea);
        const modale = await saisirTelephone('abc');
        expect(await within(modale).findByText('Numéro de téléphone suisse invalide.')).toBeInTheDocument();

        const user = userEvent.setup();
        const champ = within(modale).getByLabelText('Téléphone');
        await user.clear(champ);
        await user.type(champ, '079 123 45 67');
        await user.click(within(modale).getByRole('button', { name: 'Enregistrer' }));

        await waitFor(() => expect(updateUser).toHaveBeenCalledTimes(1));
        expect(screen.queryByText('Numéro de téléphone suisse invalide.')).not.toBeInTheDocument();
      });
    });
  });

  describe('suppression', () => {
    it("ne propose pas de supprimer son propre compte", async () => {
      renderPage();
      await screen.findByText('lea');

      expect(screen.getByRole('button', { name: 'Supprimer lea' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: `Supprimer ${admin.pseudo}` })).not.toBeInTheDocument();
    });

    it('supprime un compte apres confirmation, puis recharge la page', async () => {
      vi.mocked(deleteUser).mockResolvedValue(undefined);
      renderPage();
      await screen.findByText('lea');
      vi.mocked(getUsers).mockResolvedValue(pageDe([moi, tom]));   // sur le serveur, lea n'existe plus

      await userEvent.click(screen.getByRole('button', { name: 'Supprimer lea' }));
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer' }));

      expect(deleteUser).toHaveBeenCalledWith('u-lea');
      await waitFor(() => expect(screen.queryByText('lea')).not.toBeInTheDocument());
      expect(screen.getByText('2 utilisateurs')).toBeInTheDocument();
    });

    it('ne supprime rien si on annule', async () => {
      renderPage();
      await screen.findByText('lea');

      await userEvent.click(screen.getByRole('button', { name: 'Supprimer lea' }));
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Annuler' }));

      expect(deleteUser).not.toHaveBeenCalled();
      expect(screen.getByText('lea')).toBeInTheDocument();
    });

    it('explique un refus (409 : seul proprietaire, assis a une table…)', async () => {
      vi.mocked(deleteUser).mockRejectedValue(new ApiError(409, 'Conflict'));
      renderPage();
      await screen.findByText('lea');

      await userEvent.click(screen.getByRole('button', { name: 'Supprimer lea' }));
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer' }));

      expect(await screen.findByText(/Impossible de supprimer ce compte/)).toBeInTheDocument();
      expect(screen.getByText('lea')).toBeInTheDocument();
    });

    it('recule d une page quand on supprime le dernier compte de la derniere page', async () => {
      const vingt = Array.from({ length: 20 }, (_, i) => compte({ id: `u-${i}`, pseudo: `joueur${i}` }));
      vi.mocked(getUsers)
        .mockResolvedValueOnce(pageDe(vingt, 21, 1))      // ouverture : page 1
        .mockResolvedValueOnce(pageDe([lea], 21, 2))      // clic "suivante" : page 2, un seul compte
        .mockResolvedValueOnce(pageDe([], 20, 2))         // apres la suppression : page 2 vide
        .mockResolvedValueOnce(pageDe(vingt, 20, 1));     // on recule : page 1
      vi.mocked(deleteUser).mockResolvedValue(undefined);
      renderPage();
      await screen.findByText('Page 1 sur 2');

      await userEvent.click(screen.getByRole('button', { name: 'Page suivante' }));
      await screen.findByText('lea');
      await userEvent.click(screen.getByRole('button', { name: 'Supprimer lea' }));
      await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer' }));

      await waitFor(() => expect(getUsers).toHaveBeenLastCalledWith(1, ''));
      expect(await screen.findByText('joueur0')).toBeInTheDocument();
    });
  });
});
