import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MyProfileWithMemberships } from '@transcendence/shared';
import '@/lib/i18n';
import { ApiError } from '@/lib/api';
import { currentUserMock } from '@/lib/mocks/session';
import { InformationsPage } from './InformationsPage';
import { updateMe } from '../api';

vi.mock('../api', () => ({ updateMe: vi.fn() }));

// faux utilisateur connecté ; connect est partagé pour vérifier que la session est rechargée
let utilisateur: MyProfileWithMemberships = currentUserMock;
const connect = vi.fn();
vi.mock('@/lib/session/contexte', () => ({
  useSession: () => ({ user: utilisateur, load: false, connect, disconnect: vi.fn() }),
}));

function enregistrer() {
  return userEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
}

beforeEach(() => {
  utilisateur = currentUserMock;
  vi.mocked(updateMe).mockReset().mockResolvedValue(currentUserMock);
  connect.mockReset().mockResolvedValue(undefined);
});

describe('InformationsPage', () => {
  it('pré-remplit le formulaire avec le profil et affiche e-mail et date de naissance en lecture seule', () => {
    render(<InformationsPage />);

    expect(screen.getByLabelText('Prénom')).toHaveValue('Alex');
    expect(screen.getByLabelText('Nom')).toHaveValue('Martin');
    expect(screen.getByLabelText('Pseudo')).toHaveValue('owner_demo');
    expect(screen.getByLabelText('Téléphone (facultatif)')).toHaveValue('');
    expect(screen.getByText('owner.demo@example.com')).toBeInTheDocument();
    expect(screen.getByText('12 avril 1995')).toBeInTheDocument();
  });

  it('n’appelle pas le back quand rien n’a changé', async () => {
    render(<InformationsPage />);

    await enregistrer();

    expect(screen.getByText('Aucune modification à enregistrer.')).toBeInTheDocument();
    expect(updateMe).not.toHaveBeenCalled();
  });

  it('n’envoie que les champs modifiés, puis recharge la session', async () => {
    const user = userEvent.setup();
    render(<InformationsPage />);

    await user.clear(screen.getByLabelText('Prénom'));
    await user.type(screen.getByLabelText('Prénom'), '  Alexandre ');
    await enregistrer();

    // le pseudo n'est pas renvoyé : le back lui réappliquerait les règles de l'inscription
    expect(updateMe).toHaveBeenCalledWith({ firstName: 'Alexandre' });
    expect(connect).toHaveBeenCalled();
    expect(await screen.findByText('Tes informations ont été mises à jour.')).toBeInTheDocument();
  });

  it('met le pseudo en minuscules et envoie phone: null quand on vide le téléphone', async () => {
    const user = userEvent.setup();
    vi.mocked(updateMe).mockResolvedValue({ ...currentUserMock, phone: null });
    utilisateur = { ...currentUserMock, phone: '+41791234567' };
    render(<InformationsPage />);

    await user.clear(screen.getByLabelText('Pseudo'));
    await user.type(screen.getByLabelText('Pseudo'), 'Nouveau_Pseudo');
    await user.clear(screen.getByLabelText('Téléphone (facultatif)'));
    await enregistrer();

    expect(updateMe).toHaveBeenCalledWith({ pseudo: 'nouveau_pseudo', phone: null });
  });

  it('refuse un prénom vide sans appeler le back', async () => {
    const user = userEvent.setup();
    render(<InformationsPage />);

    await user.clear(screen.getByLabelText('Prénom'));
    await enregistrer();

    expect(screen.getByText('Ce champ est obligatoire')).toBeInTheDocument();
    expect(updateMe).not.toHaveBeenCalled();
  });

  // même limite que le back (MaxLength 50 dans users.dto.ts)
  it('refuse un prénom et un nom de plus de 50 caractères sans appeler le back', async () => {
    render(<InformationsPage />);

    fireEvent.change(screen.getByLabelText('Prénom'), { target: { value: 'a'.repeat(51) } });
    fireEvent.change(screen.getByLabelText('Nom'), { target: { value: 'b'.repeat(51) } });
    await enregistrer();

    expect(screen.getAllByText('Trop long : 50 caractères max.')).toHaveLength(2);
    expect(updateMe).not.toHaveBeenCalled();
  });

  it('refuse un nouveau pseudo qui commence par 42', async () => {
    const user = userEvent.setup();
    render(<InformationsPage />);

    await user.clear(screen.getByLabelText('Pseudo'));
    await user.type(screen.getByLabelText('Pseudo'), '42test');
    await enregistrer();

    expect(screen.getByText('Les pseudos qui commencent par « 42 » sont réservés aux comptes 42.')).toBeInTheDocument();
    expect(updateMe).not.toHaveBeenCalled();
  });

  it('affiche l’erreur sous le pseudo si il est déjà pris (409)', async () => {
    const user = userEvent.setup();
    vi.mocked(updateMe).mockRejectedValue(new ApiError(409, 'Pseudo already taken.'));
    render(<InformationsPage />);

    await user.clear(screen.getByLabelText('Pseudo'));
    await user.type(screen.getByLabelText('Pseudo'), 'deja_pris');
    await enregistrer();

    expect(await screen.findByText('Ce pseudo est déjà utilisé')).toBeInTheDocument();
    expect(connect).not.toHaveBeenCalled();
  });

  it('affiche l’erreur sous le téléphone si le back le refuse (400)', async () => {
    const user = userEvent.setup();
    vi.mocked(updateMe).mockRejectedValue(new ApiError(400, 'phone must be a valid phone number'));
    render(<InformationsPage />);

    // bien formé pour le front, mais refusé par le back (pas un numéro suisse)
    await user.type(screen.getByLabelText('Téléphone (facultatif)'), '123 456 789');
    await enregistrer();

    expect(await screen.findByText('Numéro de téléphone suisse invalide.')).toBeInTheDocument();
    // le message vient bien de la réponse du back, pas de la vérification du front
    expect(updateMe).toHaveBeenCalledWith({ phone: '123 456 789' });
    expect(connect).not.toHaveBeenCalled();
  });

  describe('téléphone vérifié avant envoi', () => {
    it.each([
      ['des lettres', 'abc'],
      ['un tiret', '079-123-45-67'],
      ['trop peu de chiffres', '079 123'],
      ['trop de chiffres', '079 123 45 67 89 01 23'],
    ])('refuse %s sans appeler le back, avec l’erreur sous le champ', async (_, valeur) => {
      const user = userEvent.setup();
      render(<InformationsPage />);

      await user.type(screen.getByLabelText('Téléphone (facultatif)'), valeur);
      await enregistrer();

      const champ = screen.getByLabelText('Téléphone (facultatif)');
      expect(champ).toHaveAccessibleDescription(expect.stringContaining('Numéro de téléphone suisse invalide.'));
      expect(updateMe).not.toHaveBeenCalled();
    });

    it.each([
      ['format local', '079 123 45 67'],
      ['format international', '+41 79 123 45 67'],
    ])('envoie un numéro valide (%s)', async (_, valeur) => {
      const user = userEvent.setup();
      render(<InformationsPage />);

      await user.type(screen.getByLabelText('Téléphone (facultatif)'), valeur);
      await enregistrer();

      expect(updateMe).toHaveBeenCalledWith({ phone: valeur });
      expect(screen.queryByText('Numéro de téléphone suisse invalide.')).not.toBeInTheDocument();
    });

    it('envoie le numéro sans les espaces autour', async () => {
      const user = userEvent.setup();
      render(<InformationsPage />);

      await user.type(screen.getByLabelText('Téléphone (facultatif)'), '  079 123 45 67  ');
      await enregistrer();

      expect(updateMe).toHaveBeenCalledWith({ phone: '079 123 45 67' });
    });

    it('efface l’erreur dès qu’on retouche le champ', async () => {
      const user = userEvent.setup();
      render(<InformationsPage />);

      await user.type(screen.getByLabelText('Téléphone (facultatif)'), 'abc');
      await enregistrer();
      expect(screen.getByText('Numéro de téléphone suisse invalide.')).toBeInTheDocument();

      await user.clear(screen.getByLabelText('Téléphone (facultatif)'));

      expect(screen.queryByText('Numéro de téléphone suisse invalide.')).not.toBeInTheDocument();
    });

    it('envoie le numéro corrigé après une erreur', async () => {
      const user = userEvent.setup();
      render(<InformationsPage />);
      const champ = screen.getByLabelText('Téléphone (facultatif)');

      await user.type(champ, 'abc');
      await enregistrer();
      expect(updateMe).not.toHaveBeenCalled();

      await user.clear(champ);
      await user.type(champ, '079 123 45 67');
      await enregistrer();

      expect(updateMe).toHaveBeenCalledTimes(1);
      expect(updateMe).toHaveBeenCalledWith({ phone: '079 123 45 67' });
    });
  });

  it('affiche une erreur générique si le back échoue', async () => {
    const user = userEvent.setup();
    vi.mocked(updateMe).mockRejectedValue(new ApiError(500, 'boom'));
    render(<InformationsPage />);

    await user.type(screen.getByLabelText('Nom'), 'x');
    await enregistrer();

    expect(await screen.findByRole('alert')).toHaveTextContent("L'enregistrement a échoué, réessaie plus tard.");
  });
});
