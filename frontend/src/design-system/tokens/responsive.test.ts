import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Garde le cadre responsive décrit dans docs/frontend.md (5.5) :
// les media queries n'utilisent que les tailles d'écran nommées de ecrans.css,
// et les largeurs de contenu passent par les jetons --conteneur-*.

const SRC = path.resolve(import.meta.dirname, '../..');

// noms déclarés dans ecrans.css (xs, s, m) ; l = styles par défaut, sans media query
const TAILLES_ECRAN = ['(--xs)', '(--s)', '(--m)'];

// au-delà, c'est une largeur de contenu : elle doit venir d'un jeton --conteneur-*
const LARGEUR_MAX_LIBRE = 400;

// on retire les commentaires et les déclarations @custom-media (seul endroit où les valeurs sont écrites),
// en gardant les retours à la ligne pour que les numéros de ligne restent justes
function sansCommentaires(css: string): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, (bloc) => bloc.replace(/[^\n]/g, ' '))
    .replace(/@custom-media[^;]*;/g, (bloc) => bloc.replace(/[^\n]/g, ' '));
}

function fichiersCss(): { fichier: string; contenu: string }[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.css'))
    .map((f) => ({ fichier: f, contenu: sansCommentaires(readFileSync(path.join(SRC, f), 'utf8')) }));
}

function ligne(contenu: string, index: number): number {
  return contenu.slice(0, index).split('\n').length;
}

describe('cadre responsive', () => {
  it('les media queries utilisent les tailles d’écran nommées (--xs, --s, --m)', () => {
    const horsEchelle: string[] = [];
    for (const { fichier, contenu } of fichiersCss()) {
      for (const media of contenu.matchAll(/@media([^{]*)/g)) {
        if (!TAILLES_ECRAN.includes(media[1].trim()))
          horsEchelle.push(`${fichier}:${ligne(contenu, media.index)} → ${media[0].trim()}`);
      }
    }
    expect(horsEchelle).toEqual([]);
  });

  it('chaque fichier qui utilise une taille d’écran importe ecrans.css', () => {
    const sansImport = fichiersCss()
      .filter(({ contenu }) => contenu.includes('@media') && !/@import\s+['"][^'"]*ecrans\.css['"]/.test(contenu))
      .map(({ fichier }) => fichier);
    expect(sansImport).toEqual([]);
  });

  it('ecrans.css déclare les trois tailles d’écran', () => {
    const ecrans = readFileSync(path.join(SRC, 'design-system/tokens/ecrans.css'), 'utf8');
    expect(ecrans).toContain('@custom-media --xs (max-width: 639px);');
    expect(ecrans).toContain('@custom-media --s (max-width: 767px);');
    expect(ecrans).toContain('@custom-media --m (max-width: 1023px);');
  });

  it('les largeurs de contenu passent par les jetons --conteneur-*', () => {
    const enDur: string[] = [];
    for (const { fichier, contenu } of fichiersCss()) {
      const sansMedia = contenu.replace(/@media[^{]*/g, '');
      for (const largeur of sansMedia.matchAll(/max-width:\s*(\d+)px/g)) {
        if (Number(largeur[1]) > LARGEUR_MAX_LIBRE)
          enDur.push(`${fichier}:${ligne(sansMedia, largeur.index)} → ${largeur[0]}`);
      }
    }
    expect(enDur).toEqual([]);
  });

  it('les composants du design system prennent leurs tailles dans les jetons (pas de px en dur)', () => {
    const enDur: string[] = [];
    for (const { fichier, contenu } of fichiersCss()) {
      if (!fichier.startsWith('design-system/') || !fichier.endsWith('.module.css'))
        continue;
      const sansMedia = contenu.replace(/@media[^{]*/g, '');
      const tailles = /(?<![-\w])(?:width|height|min-width|min-height|max-width|max-height|top|left|right|bottom|font-size|line-height)\s*:\s*[^;{}]*?(\d*\.?\d+)(px|rem)/g;
      for (const taille of sansMedia.matchAll(tailles)) {
        // 1 ou 2 px : épaisseur de trait ou élément masqué, comme une bordure
        if (taille[2] === 'px' && Number(taille[1]) <= 2)
          continue;
        enDur.push(`${fichier}:${ligne(sansMedia, taille.index)} → ${taille[0].trim()}`);
      }
    }
    expect(enDur).toEqual([]);
  });

  it('chaque jeton de conteneur et chaque classe .conteneur-* existe dans tokens.css', () => {
    const tokens = readFileSync(path.join(SRC, 'design-system/tokens/tokens.css'), 'utf8');
    for (const taille of ['xs', 's', 'm', 'l', 'xl']) {
      expect(tokens).toContain(`--conteneur-${taille}:`);
      expect(tokens).toContain(`.conteneur-${taille}`);
    }
  });

  // Lightning CSS renomme les view-transition-class des modules (zoom-table → _1ZEqVW_zoom-table) :
  // les règles ::view-transition-*(.zoom-table) de index.css ne les trouveraient plus
  it('les view-transition-class sont déclarées hors des .module.css (classe globale dans index.css)', () => {
    const dansModule = fichiersCss()
      .filter(({ fichier }) => fichier.endsWith('.module.css'))
      .flatMap(({ fichier, contenu }) =>
        [...contenu.matchAll(/view-transition-class\s*:[^;}]*/g)].map((v) => `${fichier}:${ligne(contenu, v.index)} → ${v[0].trim()}`));
    expect(dansModule).toEqual([]);
  });
});
