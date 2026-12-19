import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import '@/lib/i18n';
import { NotFoundPage } from './NotFoundPage';

/*
 * Page 404 (URL inconnue, et réutilisée pour une table introuvable).
 * Ces tests gardent le contenu pendant la refonte visuelle (design system) :
 * un titre, un texte « introuvable », un lien vers le lobby.
 * Le cadre (en-tête du Layout) se vérifie à la main, voir le ticket.
 */

function renderNotFound() {
  return render(
    <MemoryRouter>
      <NotFoundPage />
    </MemoryRouter>,
  );
}

describe('NotFoundPage', () => {
  it('a un titre de niveau 1', () => {
    renderNotFound();
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
  });

  it('dit que la page est introuvable', () => {
    renderNotFound();
    expect(screen.getByText(/introuvable/i)).toBeInTheDocument();
  });

  it('a un lien vers le lobby', () => {
    renderNotFound();
    const liens = screen.getAllByRole('link').map((lien) => lien.getAttribute('href'));
    expect(liens).toContain('/');
  });
});
