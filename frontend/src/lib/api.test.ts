// Ticket « emails dans la langue de l'utilisateur » (#15), écrit à partir du ticket.
// Chaque appel à l'API envoie `Accept-Language: <langue choisie sur le site>`,
// pour que le backend écrive l'email dans cette langue.
// Piège : le navigateur envoie déjà un Accept-Language, celui de l'OS. Ce qui compte
// est la langue choisie sur le site, pas celle du système.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import i18n from '@/lib/i18n';
import { request } from '@/lib/api';

const fetchMock = vi.fn();

// Les en-têtes du dernier appel, quelle que soit leur forme (objet ou Headers).
function dernierEnTete(nom: string): string | null {
  const init = fetchMock.mock.calls.at(-1)?.[1] as RequestInit | undefined;
  return new Headers(init?.headers).get(nom);
}

beforeEach(() => {
  // une réponse NEUVE par appel : un corps ne se lit qu'une fois
  fetchMock
    .mockReset()
    .mockImplementation(() => Promise.resolve(new Response('{}', { status: 200 })));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('request() envoie la langue du site', () => {
  it.each(['fr', 'en', 'de'])('site en %s -> Accept-Language: %s', async (langue) => {
    await i18n.changeLanguage(langue);
    await request('GET', '/users/me/export');
    expect(dernierEnTete('Accept-Language')).toBe(langue);
  });

  it("la langue du site, pas celle du système", async () => {
    vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('fr-FR');
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['fr-FR', 'fr']);
    await i18n.changeLanguage('de');

    await request('GET', '/users/me/export');

    expect(dernierEnTete('Accept-Language')).toBe('de');
  });

  it('suit un changement de langue en cours de visite', async () => {
    await i18n.changeLanguage('fr');
    await request('GET', '/users/me/export');
    expect(dernierEnTete('Accept-Language')).toBe('fr');

    await i18n.changeLanguage('de');
    await request('GET', '/users/me/export');
    expect(dernierEnTete('Accept-Language')).toBe('de');
  });

  it('une variante régionale est envoyée comme la langue supportée (de-CH -> de)', async () => {
    await i18n.changeLanguage('de-CH');
    await request('GET', '/users/me/export');
    expect(dernierEnTete('Accept-Language')).toBe('de');
  });

  it('avec un corps : la langue ET le Content-Type JSON', async () => {
    await i18n.changeLanguage('de');
    await request('PATCH', '/users/me', { lastName: 'Dupont' });
    expect(dernierEnTete('Accept-Language')).toBe('de');
    expect(dernierEnTete('Content-Type')).toBe('application/json');
  });

  it('sans corps : pas de Content-Type inventé', async () => {
    await i18n.changeLanguage('de');
    await request('DELETE', '/reservations/r-1');
    expect(dernierEnTete('Content-Type')).toBeNull();
  });
});
