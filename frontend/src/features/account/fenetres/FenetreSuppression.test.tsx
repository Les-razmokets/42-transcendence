import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/lib/i18n';
import { ApiError } from '@/lib/api';
import { FenetreSuppression } from './FenetreSuppression';
import { deleteMe } from '../api';

vi.mock('../api', () => ({ deleteMe: vi.fn() }));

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

const onFermer = vi.fn();
const onSupprimer = vi.fn();

function afficher(avecMdp: boolean) {
  return render(<FenetreSuppression avecMdp={avecMdp} onFermer={onFermer} onSupprimer={onSupprimer} />);
}

function confirmer() {
  return userEvent.click(screen.getByRole('button', { name: 'Supprimer définitivement' }));
}

beforeEach(() => {
  vi.mocked(deleteMe).mockReset().mockResolvedValue(undefined);
  onFermer.mockReset();
  onSupprimer.mockReset();
});

describe('FenetreSuppression : compte avec mot de passe', () => {
  it('demande le mot de passe et n’appelle pas le back si il est vide', async () => {
    afficher(true);

    await confirmer();

    expect(screen.getByText('Saisis ton mot de passe pour confirmer.')).toBeInTheDocument();
    expect(deleteMe).not.toHaveBeenCalled();
  });

  it('envoie le mot de passe puis prévient la page', async () => {
    const user = userEvent.setup();
    afficher(true);

    await user.type(screen.getByLabelText('Confirme avec ton mot de passe'), 'MotDePasse1!');
    await confirmer();

    expect(deleteMe).toHaveBeenCalledWith('MotDePasse1!');
    expect(onSupprimer).toHaveBeenCalled();
  });

  it('valide aussi avec la touche Entrée dans le champ', async () => {
    const user = userEvent.setup();
    afficher(true);

    await user.type(screen.getByLabelText('Confirme avec ton mot de passe'), 'MotDePasse1!{Enter}');

    expect(deleteMe).toHaveBeenCalledWith('MotDePasse1!');
  });

  it('affiche « mot de passe incorrect » sous le champ (403)', async () => {
    const user = userEvent.setup();
    vi.mocked(deleteMe).mockRejectedValue(new ApiError(403, 'Invalid password.'));
    afficher(true);

    await user.type(screen.getByLabelText('Confirme avec ton mot de passe'), 'faux');
    await confirmer();

    expect(await screen.findByText('Mot de passe incorrect.')).toBeInTheDocument();
    expect(onSupprimer).not.toHaveBeenCalled();
  });

  it('explique qu’il faut nommer un autre propriétaire (409 sole owner)', async () => {
    const user = userEvent.setup();
    vi.mocked(deleteMe).mockRejectedValue(
      new ApiError(409, 'Sole owner of a casino. Appoint an other owner before deleting this account.'),
    );
    afficher(true);

    await user.type(screen.getByLabelText('Confirme avec ton mot de passe'), 'MotDePasse1!');
    await confirmer();

    expect(await screen.findByRole('alert')).toHaveTextContent(/seul propriétaire d'un casino/);
  });

  it('explique qu’il faut d’abord quitter la table (409 seated)', async () => {
    const user = userEvent.setup();
    vi.mocked(deleteMe).mockRejectedValue(new ApiError(409, 'Please finish your session first.'));
    afficher(true);

    await user.type(screen.getByLabelText('Confirme avec ton mot de passe'), 'MotDePasse1!');
    await confirmer();

    expect(await screen.findByRole('alert')).toHaveTextContent(/assis à une table/);
  });

  it('« Garder mon compte » ferme la fenêtre sans rien supprimer', async () => {
    afficher(true);

    await userEvent.click(screen.getByRole('button', { name: 'Garder mon compte' }));

    expect(onFermer).toHaveBeenCalled();
    expect(deleteMe).not.toHaveBeenCalled();
  });
});

describe('FenetreSuppression : compte 42 (sans mot de passe)', () => {
  it('n’affiche pas de champ mot de passe et explique la règle des 5 minutes', () => {
    afficher(false);

    expect(screen.queryByLabelText('Confirme avec ton mot de passe')).toBeNull();
    expect(screen.getByText(/moins de 5 minutes/)).toBeInTheDocument();
  });

  it('supprime sans envoyer de mot de passe', async () => {
    afficher(false);

    await confirmer();

    expect(deleteMe).toHaveBeenCalledWith(undefined);
    expect(onSupprimer).toHaveBeenCalled();
  });

  it('demande de se reconnecter si la connexion est trop ancienne (403)', async () => {
    vi.mocked(deleteMe).mockRejectedValue(new ApiError(403, 'Session is too old, please log in again.'));
    afficher(false);

    await confirmer();

    expect(await screen.findByRole('alert')).toHaveTextContent(/reconnecte-toi avec 42/);
  });
});
