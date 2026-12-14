// Tests 5 à 8, 10 et 11 du doc i18n : détection, persistance, <html lang>, pluriels.
// Chaque test recharge le module i18n à neuf, comme une nouvelle visite du site.
//
// Contrat supposé : le choix est sauvegardé dans localStorage sous la clé « i18nextLng »
// (clé par défaut d'i18next-browser-languagedetector). Une autre clé ? Changez CLE_STOCKAGE.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { i18n as I18n } from 'i18next';
import { LANGUES, valeur } from '@/test/i18n-outils';

const CLE_STOCKAGE = 'i18nextLng';

function navigateur(...langues: string[]) {
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue(langues[0]);
  vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(langues);
}

async function nouvelleVisite(): Promise<I18n> {
  vi.resetModules();
  const i18n = (await import('@/lib/i18n')).default;
  if (!i18n.isInitialized) await new Promise<void>((ok) => i18n.on('initialized', () => ok()));
  return i18n;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('lang');
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('langue au premier chargement', () => {
  it('5. navigateur en de-DE → interface en allemand', async () => {
    navigateur('de-DE', 'de');
    const i18n = await nouvelleVisite();
    expect(i18n.resolvedLanguage).toBe('de');
    expect(i18n.t('connexion.titre')).toBe(valeur('de', 'connexion.titre'));
  });

  it('5 bis. navigateur en en-GB → interface en anglais (variante régionale)', async () => {
    navigateur('en-GB');
    const i18n = await nouvelleVisite();
    expect(i18n.resolvedLanguage).toBe('en');
  });

  it('6. navigateur en it-CH (non supporté) → anglais, aucune clé brute', async () => {
    navigateur('it-CH', 'it');
    const i18n = await nouvelleVisite();
    expect(i18n.resolvedLanguage).toBe('en');
    expect(i18n.t('connexion.titre')).toBe(valeur('en', 'connexion.titre'));
    expect(i18n.t('connexion.titre')).not.toBe('connexion.titre');
  });

  it('6 bis. seules fr, en et de sont proposées', async () => {
    navigateur('fr-CH');
    const i18n = await nouvelleVisite();
    const supportees = (i18n.options.supportedLngs || []).filter((l) => l !== 'cimode');
    expect([...supportees].sort()).toEqual([...LANGUES].sort());
  });
});

describe('persistance du choix', () => {
  it('7. choisir English puis recharger → toujours anglais, même navigateur en allemand', async () => {
    navigateur('de-DE', 'de');
    const premiere = await nouvelleVisite();
    await premiere.changeLanguage('en');

    const seconde = await nouvelleVisite();
    expect(seconde.resolvedLanguage).toBe('en');
  });

  it('8. valeur corrompue dans le stockage → démarre quand même dans une langue supportée', async () => {
    localStorage.setItem(CLE_STOCKAGE, 'klingon');
    navigateur('ja-JP', 'ja');
    const i18n = await nouvelleVisite();
    expect(LANGUES).toContain(i18n.resolvedLanguage);
    expect(i18n.t('connexion.titre')).not.toBe('connexion.titre');
  });
});

describe('<html lang>', () => {
  it('10. suit la langue détectée au démarrage', async () => {
    navigateur('de-DE', 'de');
    await nouvelleVisite();
    expect(document.documentElement.lang).toBe('de');
  });

  it('10 bis. suit chaque changement de langue', async () => {
    navigateur('fr-CH', 'fr');
    const i18n = await nouvelleVisite();
    await i18n.changeLanguage('en');
    expect(document.documentElement.lang).toBe('en');
    await i18n.changeLanguage('de');
    expect(document.documentElement.lang).toBe('de');
  });
});

describe('11. pluriels', () => {
  // On compare la *forme* des phrases (chiffres masqués), pas leur texte exact.
  const forme = (i18n: I18n, cle: string, count: number, lng: string) =>
    i18n.t(cle, { count, lng }).replace(/\d+/g, '#');

  const CLES = ['lobby.placesLibres', 'table.choisisTaPlace'];

  it.each(CLES)('%s : en français, 0 est au singulier', async (cle) => {
    const i18n = await nouvelleVisite();
    expect(forme(i18n, cle, 0, 'fr')).toBe(forme(i18n, cle, 1, 'fr'));
    expect(forme(i18n, cle, 2, 'fr')).not.toBe(forme(i18n, cle, 1, 'fr'));
  });

  it.each(CLES.flatMap((cle) => [[cle, 'en'], [cle, 'de']]))(
    '%s : en %s, 0 est au pluriel',
    async (cle, lng) => {
      const i18n = await nouvelleVisite();
      expect(forme(i18n, cle, 0, lng)).toBe(forme(i18n, cle, 2, lng));
      expect(i18n.t(cle, { count: 2, lng })).not.toBe(i18n.t(cle, { count: 2, lng: 'fr' }));
    },
  );

  // Ici la phrase contient un nom qui s'accorde (« seat(s) », « Platz/Plätze ») :
  // 1 et 2 doivent donc donner deux formes différentes.
  it.each(['en', 'de'])('lobby.placesLibres : en %s, 1 et 2 ont des formes différentes', async (lng) => {
    const i18n = await nouvelleVisite();
    expect(forme(i18n, 'lobby.placesLibres', 1, lng)).not.toBe(forme(i18n, 'lobby.placesLibres', 2, lng));
  });
});
