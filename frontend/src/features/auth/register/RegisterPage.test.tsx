import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import '@/lib/i18n';
import { ApiError } from '@/lib/api';
import { RegisterPage } from './RegisterPage';
import { inscription } from '../api';

// on remplace l'appel au backend par une fausse fonction
vi.mock('../api', () => ({ inscription: vi.fn() }));

// on rend la page sur "/register" et une page factice sur "/login" pour vérifier la redirection
function renderRegister() {
  return render(
    <MemoryRouter initialEntries={['/register']}>
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/login" element={<p>Page connexion</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function remplir(motDePasse = 'MotDePasse1!', dateNaissance = '2000-01-01', confirmation = motDePasse) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Prénom'), 'Dusan');
  await user.type(screen.getByLabelText('Nom'), 'Fama');
  await user.type(screen.getByLabelText('Pseudo'), 'dusan');
  await user.type(screen.getByLabelText('E-mail'), 'dusan@exemple.ch');
  await user.type(screen.getByLabelText('Mot de passe'), motDePasse);
  await user.type(screen.getByLabelText('Confirmer le mot de passe'), confirmation);
  // userEvent.type gère mal les <input type="date"> dans jsdom : on change la valeur directement
  fireEvent.change(screen.getByLabelText('Date de naissance'), { target: { value: dateNaissance } });
}

function envoyer() {
  return userEvent.click(screen.getByRole('button', { name: 'Créer mon compte' }));
}

describe('RegisterPage', () => {
  beforeEach(() => {
    vi.mocked(inscription).mockReset();
  });

  it("affiche les erreurs et n'appelle pas le backend si le formulaire est vide", async () => {
    renderRegister();

    await envoyer();

    // prénom, nom et date de naissance
    expect(screen.getAllByText('Ce champ est obligatoire')).toHaveLength(3);
    expect(screen.getByText(/^Pseudo invalide : lettres, chiffres/)).toBeInTheDocument();
    expect(screen.getByText('Adresse e-mail invalide')).toBeInTheDocument();
    expect(screen.getByText(/^Mot de passe trop faible : 8 caractères min/)).toBeInTheDocument();
    expect(inscription).not.toHaveBeenCalled();
  });

  it('refuse un mot de passe sans symbole', async () => {
    renderRegister();

    await remplir('MotDePasse1');
    await envoyer();

    expect(screen.getByText(/^Mot de passe trop faible : 8 caractères min/)).toBeInTheDocument();
    expect(inscription).not.toHaveBeenCalled();
  });

  it('refuse une confirmation différente du mot de passe', async () => {
    renderRegister();

    await remplir('MotDePasse1!', '2000-01-01', 'MotDePasse2!');
    await envoyer();

    expect(screen.getByText('Les mots de passe ne correspondent pas.')).toBeInTheDocument();
    expect(inscription).not.toHaveBeenCalled();
  });

  it('refuse une personne de moins de 18 ans', async () => {
    renderRegister();

    const annee = new Date().getFullYear() - 10;
    await remplir('MotDePasse1!', `${annee}-01-01`);
    await envoyer();

    expect(screen.getByText('Tu dois avoir au moins 18 ans.')).toBeInTheDocument();
    expect(inscription).not.toHaveBeenCalled();
  });

  it('envoie les données et redirige vers /login si tout est valide', async () => {
    vi.mocked(inscription).mockResolvedValue({} as Awaited<ReturnType<typeof inscription>>);
    renderRegister();

    await remplir();
    await envoyer();

    expect(inscription).toHaveBeenCalledWith({
      prenom: 'Dusan',
      nom: 'Fama',
      pseudo: 'dusan',
      email: 'dusan@exemple.ch',
      motDePasse: 'MotDePasse1!',
      dateNaissance: '2000-01-01',
    });
    expect(await screen.findByText('Page connexion')).toBeInTheDocument();
  });

  it('affiche une erreur sous le pseudo si il est déjà utilisé (409)', async () => {
    vi.mocked(inscription).mockRejectedValue(new ApiError(409, 'Pseudo already in use.'));
    renderRegister();

    await remplir();
    await envoyer();

    expect(await screen.findByText('Ce pseudo est déjà utilisé')).toBeInTheDocument();
  });
  // filet de sécurité si le back refuse un e-mail que le front a laissé passer
  it("affiche l'erreur sous l'e-mail si le back le refuse (400)", async () => {
    vi.mocked(inscription).mockRejectedValue(new ApiError(400, 'email must be an email'));
    renderRegister();

    await remplir();
    await envoyer();

    expect(await screen.findByText('Adresse e-mail invalide')).toBeInTheDocument();
    expect(screen.queryByText('Les informations envoyées sont invalides.')).not.toBeInTheDocument();
  });

  it('garde le message général pour un autre 400', async () => {
    vi.mocked(inscription).mockRejectedValue(new ApiError(400, 'birthDate must be a Date instance'));
    renderRegister();

    await remplir();
    await envoyer();

    expect(await screen.findByText('Les informations envoyées sont invalides.')).toBeInTheDocument();
    expect(screen.queryByText('Adresse e-mail invalide')).not.toBeInTheDocument();
  });

  it('refuse un pseudo qui commence par 42 (réservé aux comptes 42)', async () => {
    renderRegister();

    await remplir();
    const user = userEvent.setup();
    await user.clear(screen.getByLabelText('Pseudo'));
    await user.type(screen.getByLabelText('Pseudo'), '42test');
    await envoyer();

    expect(screen.getByText('Les pseudos qui commencent par « 42 » sont réservés aux comptes 42.')).toBeInTheDocument();
    expect(inscription).not.toHaveBeenCalled();
  });

  it('refuse un pseudo de plus de 20 caractères', async () => {
    renderRegister();

    await remplir();
    const user = userEvent.setup();
    await user.clear(screen.getByLabelText('Pseudo'));
    await user.type(screen.getByLabelText('Pseudo'), 'a'.repeat(21));
    await envoyer();

    expect(screen.getByText(/^Pseudo invalide : lettres, chiffres/)).toBeInTheDocument();
    expect(inscription).not.toHaveBeenCalled();
  });

  // mêmes limites que le back (users.dto.ts) : sinon il répond 400 sans dire quel champ
  it('refuse un prénom et un nom de plus de 50 caractères', async () => {
    renderRegister();

    await remplir();
    fireEvent.change(screen.getByLabelText('Prénom'), { target: { value: 'a'.repeat(51) } });
    fireEvent.change(screen.getByLabelText('Nom'), { target: { value: 'b'.repeat(51) } });
    await envoyer();

    expect(screen.getAllByText('Trop long : 50 caractères max.')).toHaveLength(2);
    expect(inscription).not.toHaveBeenCalled();
  });

  it('refuse un e-mail sans domaine complet', async () => {
    renderRegister();

    await remplir();
    fireEvent.change(screen.getByLabelText('E-mail'), { target: { value: 'dusan@exemple' } });
    await envoyer();

    expect(screen.getByText('Adresse e-mail invalide')).toBeInTheDocument();
    expect(inscription).not.toHaveBeenCalled();
  });

  it('refuse une date de naissance avant 1900', async () => {
    renderRegister();

    await remplir('MotDePasse1!', '1899-12-31');
    await envoyer();

    expect(screen.getByText('Date de naissance invalide')).toBeInTheDocument();
    expect(inscription).not.toHaveBeenCalled();
  });
});

// Ligne « En créant un compte, tu acceptes les conditions… et la politique… » :
// deux liens vers les pages légales, ouverts dans un nouvel onglet
// pour ne pas perdre ce qui est déjà tapé dans le formulaire.
describe('RegisterPage, liens légaux', () => {
  it.each([
    ["conditions d'utilisation", '/terms'],
    ['politique de confidentialité', '/privacy'],
  ])('a un lien « %s » vers %s, dans un nouvel onglet', (nom, href) => {
    renderRegister();
    const lien = screen.getByRole('link', { name: nom });
    expect(lien).toHaveAttribute('href', href);
    expect(lien).toHaveAttribute('target', '_blank');
  });

  it('garde la mention des 18 ans', () => {
    renderRegister();
    expect(screen.getByText(/au moins 18 ans/)).toBeInTheDocument();
  });
});
