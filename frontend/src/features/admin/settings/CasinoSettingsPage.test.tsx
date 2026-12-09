import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import '@/lib/i18n';
import { ApiError } from '@/lib/api';
import type { MyProfileWithMemberships, PublicCasino } from '@transcendence/shared';
import { currentUserMock } from '@/lib/mocks/session';
import { CasinoSettingsPage } from './CasinoSettingsPage';
import { getCasino, updateCasino } from './api';

vi.mock('./api', () => ({
  getCasino: vi.fn(),
  updateCasino: vi.fn(),
}));

// faux utilisateur connecte, modifiable test par test.
// connect est partage, pour verifier que la session est rechargee.
let utilisateur: MyProfileWithMemberships = currentUserMock;
const connect = vi.fn();
vi.mock('@/lib/session/contexte', () => ({
  useSession: () => ({ user: utilisateur, load: false, connect, disconnect: vi.fn() }),
}));

const casino: PublicCasino = {
  id: 'casino-1',
  name: 'Casino du Lac',
  city: 'Lausanne',
  address: 'Quai 1',
};

// currentUserMock: OWNER de casino-1, FLOOR de casino-2
function renderPage(casinoId = 'casino-1') {
  return render(
    <MemoryRouter initialEntries={[`/admin/casinos/${casinoId}/settings`]}>
      <Routes>
        <Route path="/admin/casinos/:casinoId/settings" element={<CasinoSettingsPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('CasinoSettingsPage', () => {
  beforeEach(() => {
    vi.mocked(getCasino).mockReset().mockResolvedValue(casino);
    vi.mocked(updateCasino).mockReset();
    connect.mockReset().mockResolvedValue(undefined);
    utilisateur = currentUserMock;
  });

  it('pre-remplit le formulaire avec le casino', async () => {
    renderPage();

    expect(await screen.findByLabelText('Nom du casino')).toHaveValue('Casino du Lac');
    expect(screen.getByLabelText('Ville')).toHaveValue('Lausanne');
    expect(screen.getByLabelText('Adresse')).toHaveValue('Quai 1');
    expect(getCasino).toHaveBeenCalledWith('casino-1');
  });

  it('un FLOOR voit acces refuse, sans appel au serveur', () => {
    renderPage('casino-2');

    expect(screen.getByText("Tu n'as pas accès à cette page.")).toBeInTheDocument();
    expect(getCasino).not.toHaveBeenCalled();
  });

  it('affiche une erreur si le chargement echoue', async () => {
    vi.mocked(getCasino).mockRejectedValue(new ApiError(500, 'boom'));
    renderPage();

    expect(await screen.findByText('Impossible de charger les réglages du casino.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enregistrer' })).not.toBeInTheDocument();
  });

  it('enregistre les valeurs sans espaces et recharge la session', async () => {
    vi.mocked(updateCasino).mockResolvedValue({ ...casino, city: 'Genève' });
    renderPage();
    const user = userEvent.setup();

    const ville = await screen.findByLabelText('Ville');
    await user.clear(ville);
    await user.type(ville, '  Genève  ');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));

    expect(updateCasino).toHaveBeenCalledWith('casino-1', {
      name: 'Casino du Lac',
      city: 'Genève',
      address: 'Quai 1',
    });
    expect(await screen.findByText('Réglages enregistrés.')).toBeInTheDocument();
    expect(ville).toHaveValue('Genève');
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("n'envoie rien si un champ est vide", async () => {
    renderPage();
    const user = userEvent.setup();

    await user.clear(await screen.findByLabelText('Nom du casino'));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));

    expect(screen.getByText('Ce champ est obligatoire.')).toBeInTheDocument();
    expect(updateCasino).not.toHaveBeenCalled();
  });

  it("n'envoie rien si un champ est trop long", async () => {
    renderPage();
    const user = userEvent.setup();

    const nom = await screen.findByLabelText('Nom du casino');
    await user.clear(nom);
    await user.type(nom, 'a'.repeat(51));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));

    expect(screen.getByText('Trop long : 50 caractères maximum.')).toBeInTheDocument();
    expect(updateCasino).not.toHaveBeenCalled();
  });

  it('affiche le message du serveur si le nom est deja pris (409)', async () => {
    vi.mocked(updateCasino).mockRejectedValue(new ApiError(409, 'Conflict'));
    renderPage();
    const user = userEvent.setup();

    await screen.findByLabelText('Nom du casino');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));

    expect(
      await screen.findByText('Ce nom ou cette adresse est déjà utilisé par un autre casino.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Réglages enregistrés.')).not.toBeInTheDocument();
    expect(connect).not.toHaveBeenCalled();
  });

  it("reste un succes si le rechargement de la session echoue", async () => {
    vi.mocked(updateCasino).mockResolvedValue(casino);
    connect.mockRejectedValue(new Error('reseau'));
    renderPage();
    const user = userEvent.setup();

    await screen.findByLabelText('Nom du casino');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));

    expect(await screen.findByText('Réglages enregistrés.')).toBeInTheDocument();
    expect(screen.queryByText('Une erreur est survenue, réessaie plus tard.')).not.toBeInTheDocument();
  });
});
