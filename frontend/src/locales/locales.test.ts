// Tests 1 à 4 du doc i18n : cohérence des fichiers de traduction.
// Ils ne regardent que les JSON, pas le code.
import { describe, it, expect } from 'vitest';
import { LANGUES, lireLocale, aplatir, cheminLocale, type Langue } from '@/test/i18n-outils';

const VARIABLE = /{{\s*([\w.]+)\s*}}/g;

function plat(lng: Langue): Record<string, unknown> {
  const arbre = lireLocale(lng);
  if (!arbre) throw new Error(`Fichier manquant : ${cheminLocale(lng)}`);
  return aplatir(arbre);
}

function variables(texte: string): string[] {
  return [...texte.matchAll(VARIABLE)].map((m) => m[1]).sort();
}

describe('fichiers de traduction', () => {
  it.each(LANGUES)('%s.json existe et est un JSON valide', (lng) => {
    expect(() => plat(lng)).not.toThrow();
  });

  it.each(['en', 'de'] as const)('1. %s.json a exactement les mêmes clés que fr.json', (lng) => {
    const reference = Object.keys(plat('fr')).sort();
    const cles = Object.keys(plat(lng)).sort();
    expect({ manquantes: reference.filter((c) => !cles.includes(c)), enTrop: cles.filter((c) => !reference.includes(c)) })
      .toEqual({ manquantes: [], enTrop: [] });
  });

  it.each(['en', 'de'] as const)('2. %s.json garde les mêmes {{variables}} que fr.json', (lng) => {
    const fr = plat('fr');
    const autre = plat(lng);
    const differences = Object.keys(fr)
      .filter((cle) => typeof autre[cle] === 'string')
      .filter((cle) => variables(fr[cle] as string).join() !== variables(autre[cle] as string).join())
      .map((cle) => `${cle}: fr=[${variables(fr[cle] as string)}] ${lng}=[${variables(autre[cle] as string)}]`);
    expect(differences).toEqual([]);
  });

  it.each(LANGUES)('3. %s.json : que des chaînes non vides, jamais égales à leur clé', (lng) => {
    const fautives = Object.entries(plat(lng))
      // Comparaison au chemin complet seulement : les clés sont en français, donc
      // `connexion.ou` → « ou » est légitime en fr.
      .filter(([cle, v]) => typeof v !== 'string' || v.trim() === '' || v === cle)
      .map(([cle]) => cle);
    expect(fautives).toEqual([]);
  });

  it.each(LANGUES)('4. %s.json : toute clé _one a son _other (et inversement)', (lng) => {
    const cles = Object.keys(plat(lng));
    const orphelines = [
      ...cles.filter((c) => c.endsWith('_one') && !cles.includes(c.replace(/_one$/, '_other'))),
      ...cles.filter((c) => c.endsWith('_other') && !cles.includes(c.replace(/_other$/, '_one'))),
    ];
    expect(orphelines).toEqual([]);
  });

  // Garde-fous en plus : un fichier copié-collé depuis fr.json passerait les tests 1 à 4.
  it.each(['en', 'de'] as const)('%s.json est vraiment traduit (≤ 10 %% de valeurs identiques au français)', (lng) => {
    const fr = plat('fr');
    const autre = plat(lng);
    const cles = Object.keys(fr);
    const identiques = cles.filter((c) => autre[c] === fr[c]);
    expect(identiques.length / cles.length).toBeLessThanOrEqual(0.1);
  });

  it('en.json ne contient pas de caractères typiquement français', () => {
    const fautives = Object.entries(plat('en'))
      .filter(([, v]) => typeof v === 'string' && /[éèêàâùûçôîœ«»]/i.test(v))
      .map(([cle, v]) => `${cle}: ${v}`);
    expect(fautives).toEqual([]);
  });

  it('de.json tutoie (décision : « du », jamais « Sie »)', () => {
    const fautives = Object.entries(plat('de'))
      .filter(([, v]) => typeof v === 'string' && /\b(Sie|Ihr|Ihre|Ihnen|Ihren|Ihrem|Ihrer)\b/.test(v))
      .map(([cle, v]) => `${cle}: ${v}`);
    expect(fautives).toEqual([]);
  });
});
