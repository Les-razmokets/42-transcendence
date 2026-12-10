import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import '@/lib/i18n';
import { ApiError } from '@/lib/api';
import type { MyProfileWithMemberships, PublicMember } from '@transcendence/shared';
import { currentUserMock } from '@/lib/mocks/session';
import { CasinoMembersPage } from './CasinoMembersPage';
import { addMember, changeMemberRole, getMembers, removeMember } from './api';

vi.mock('./api', () => ({
  getMembers: vi.fn(),
  addMember: vi.fn(),
  removeMember: vi.fn(),
  changeMemberRole: vi.fn(),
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

// currentUserMock: OWNER de casino-1, FLOOR de casino-2
const membres: PublicMember[] = [
  { pseudo: 'owner_demo', role: 'OWNER' },
  { pseudo: 'lea', role: 'FLOOR' },
];

function renderPage(casinoId = 'casino-1') {
  return render(
    <MemoryRouter initialEntries={[`/admin/casinos/${casinoId}/members`]}>
      <Routes>
        <Route path="/admin/casinos/:casinoId/members" element={<CasinoMembersPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('CasinoMembersPage', () => {
  beforeEach(() => {
    vi.mocked(getMembers).mockReset().mockResolvedValue(membres);
    vi.mocked(addMember).mockReset();
    vi.mocked(removeMember).mockReset();
    vi.mocked(changeMemberRole).mockReset();
    utilisateur = currentUserMock;
  });

  it('affiche les membres du casino', async () => {
    renderPage();

    expect(await screen.findByText('lea')).toBeInTheDocument();
    expect(screen.getByText('owner_demo')).toBeInTheDocument();
    expect(getMembers).toHaveBeenCalledWith('casino-1');
  });

  it('affiche une erreur si le chargement echoue', async () => {
    vi.mocked(getMembers).mockRejectedValue(new ApiError(500, 'boom'));
    renderPage();

    expect(await screen.findByText('Impossible de charger le personnel.')).toBeInTheDocument();
  });

  it('un FLOOR voit la liste mais ne peut rien modifier', async () => {
    renderPage('casino-2');

    await screen.findByText('lea');
    expect(screen.queryByRole('button', { name: 'Ajouter' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retirer lea' })).not.toBeInTheDocument();
  });

  it('un OWNER ajoute un FLOOR, sans choix de role', async () => {
    vi.mocked(addMember).mockResolvedValue({ pseudo: 'nouveau', role: 'FLOOR' });
    renderPage();
    await screen.findByText('lea');

    expect(screen.queryByRole('radio')).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Pseudo'), 'nouveau');
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));

    expect(addMember).toHaveBeenCalledWith('casino-1', 'nouveau', 'FLOOR');
    expect(await screen.findByText('nouveau')).toBeInTheDocument();
  });

  it("affiche une erreur si le pseudo n'existe pas (404)", async () => {
    vi.mocked(addMember).mockRejectedValue(new ApiError(404, 'Not Found'));
    renderPage();
    await screen.findByText('lea');

    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Pseudo'), 'inconnu');
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));

    expect(await screen.findByText('Aucun utilisateur avec ce pseudo.')).toBeInTheDocument();
  });

  it('un OWNER retire un FLOOR, mais ne peut ni retirer un OWNER ni changer de role', async () => {
    vi.mocked(removeMember).mockResolvedValue(undefined);
    renderPage();
    await screen.findByText('lea');

    expect(screen.queryByRole('button', { name: 'Retirer owner_demo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Passer/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retirer lea' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retirer' }));

    expect(removeMember).toHaveBeenCalledWith('casino-1', 'lea');
    await waitFor(() => expect(screen.queryByText('lea')).not.toBeInTheDocument());
  });

  it('ne retire rien si on annule la confirmation', async () => {
    renderPage();
    await screen.findByText('lea');

    await userEvent.click(screen.getByRole('button', { name: 'Retirer lea' }));
    const fenetre = screen.getByRole('dialog');
    expect(within(fenetre).getByText('Retirer lea du personnel ?')).toBeInTheDocument();
    await userEvent.click(within(fenetre).getByRole('button', { name: 'Annuler' }));

    expect(removeMember).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('lea')).toBeInTheDocument();
  });

  it("un ADMIN choisit le role a l'ajout et peut changer un role", async () => {
    utilisateur = { ...currentUserMock, pseudo: 'admin', role: 'ADMIN', memberships: [] };
    vi.mocked(changeMemberRole).mockResolvedValue({ pseudo: 'lea', role: 'OWNER' });
    renderPage();
    await screen.findByText('lea');

    expect(screen.getAllByRole('radio')).toHaveLength(2);

    await userEvent.click(screen.getByRole('button', { name: 'Passer lea en Owner' }));

    expect(changeMemberRole).toHaveBeenCalledWith('casino-1', 'lea', 'OWNER');
    expect(await screen.findByRole('button', { name: 'Passer lea en Floor' })).toBeInTheDocument();
  });

  it("recharge la liste si le membre a déjà été retiré ailleurs (404)", async () => {
    vi.mocked(removeMember).mockRejectedValue(new ApiError(404, 'Not Found'));
    renderPage();
    await screen.findByText('lea');
    vi.mocked(getMembers).mockResolvedValue([{ pseudo: 'owner_demo', role: 'OWNER' }]);
    await userEvent.click(screen.getByRole('button', { name: 'Retirer lea' }));
	await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retirer' }));
    expect(
      await screen.findByText('lea ne fait plus partie du personnel. La liste a été mise à jour.'),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Retirer lea' })).not.toBeInTheDocument(),
    );
    expect(getMembers).toHaveBeenCalledTimes(2);
  });

  it("recharge la liste si le membre ajouté fait déjà partie du personnel (409)", async () => {
    vi.mocked(addMember).mockRejectedValue(new ApiError(409, 'Conflict'));
    renderPage();
    await screen.findByText('lea');

    // la liste du serveur contient maintenant tom, ajouté ailleurs
    vi.mocked(getMembers).mockResolvedValue([...membres, { pseudo: 'tom', role: 'FLOOR' }]);

    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Pseudo'), 'tom');
    await user.click(screen.getByRole('button', { name: 'Ajouter' }));

    expect(
      await screen.findByText('Cette personne fait déjà partie du personnel. La liste a été mise à jour.'),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Retirer tom' })).toBeInTheDocument();
    expect(getMembers).toHaveBeenCalledTimes(2);
  });

  it("affiche l'erreur si le changement de role echoue (403)", async () => {
    utilisateur = { ...currentUserMock, pseudo: 'admin', role: 'ADMIN', memberships: [] };
    vi.mocked(changeMemberRole).mockRejectedValue(new ApiError(403, 'Forbidden'));
    renderPage();
    await screen.findByText('lea');

    await userEvent.click(screen.getByRole('button', { name: 'Passer lea en Owner' }));

    expect(await screen.findByText("Tu n'as pas le droit de faire ça.")).toBeInTheDocument();
  });
  
  it('previent si la liste ne peut pas etre rechargee', async () => {
    vi.mocked(removeMember).mockRejectedValue(new ApiError(404, 'Not Found'));
    renderPage();
    await screen.findByText('lea');

    // le rechargement qui suit le 404 echoue
    vi.mocked(getMembers).mockRejectedValue(new ApiError(500, 'boom'));
    await userEvent.click(screen.getByRole('button', { name: 'Retirer lea' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Retirer' }));

    expect(await screen.findByText('Impossible de charger le personnel.')).toBeInTheDocument();
    // l'ancienne liste reste affichee
    expect(screen.getByText('lea')).toBeInTheDocument();
  });
});
