import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@/lib/i18n';
import { ApiError, request } from '@/lib/api';
import { StatusPage } from './StatusPage';

// On garde la vraie classe ApiError, on ne remplace que request (le fetch).
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  request: vi.fn(),
}));

function texteExact(attendu: string) {
  return (_: string, element: Element | null) => element?.textContent === attendu;
}

describe('StatusPage', () => {
  beforeEach(() => {
    vi.mocked(request).mockReset();
  });

  it('succès : backend et base affichés opérationnels', async () => {
    vi.mocked(request).mockResolvedValue(undefined);
    render(<StatusPage />);

    expect(await screen.findByText(texteExact('Backend : opérationnel'))).toBeInTheDocument();
    expect(screen.getByText(texteExact('Base de données : opérationnel'))).toBeInTheDocument();
  });

  it('503 : backend opérationnel, base en panne', async () => {
    vi.mocked(request).mockRejectedValue(new ApiError(503, 'Database connection failed'));
    render(<StatusPage />);

    expect(await screen.findByText(texteExact('Backend : opérationnel'))).toBeInTheDocument();
    expect(screen.getByText(texteExact('Base de données : en panne'))).toBeInTheDocument();
  });

  it('erreur réseau : backend en panne, base inconnue', async () => {
    vi.mocked(request).mockRejectedValue(new TypeError('Failed to fetch'));
    render(<StatusPage />);

    expect(await screen.findByText(texteExact('Backend : en panne'))).toBeInTheDocument();
    expect(screen.getByText(texteExact('Base de données : inconnu'))).toBeInTheDocument();
  });
});
