import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Garde le cadre responsive décrit dans docs/frontend.md (5.5) :
// seules les tailles d'écran de l'échelle sont permises dans les media queries,
// et les largeurs de contenu passent par les jetons --conteneur-*.

const SRC = path.resolve(import.meta.dirname, '../..');

// xs, s et m ; l = styles par défaut, sans media query
const TAILLES_ECRAN = ['639px', '767px', '1023px'];

// au-delà, c'est une largeur de contenu : elle doit venir d'un jeton --conteneur-*
const LARGEUR_MAX_LIBRE = 400;

function fichiersCss(): { fichier: string; contenu: string }[] {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.css'))
    .map((f) => ({ fichier: f, contenu: readFileSync(path.join(SRC, f), 'utf8') }));
}

function ligne(contenu: string, index: number): number {
  return contenu.slice(0, index).split('\n').length;
}

describe('cadre responsive', () => {
  it('les media queries n’utilisent que les tailles d’écran de l’échelle (639, 767, 1023 px)', () => {
    const horsEchelle: string[] = [];
    for (const { fichier, contenu } of fichiersCss()) {
      for (const media of contenu.matchAll(/@media[^{]*/g)) {
        for (const largeur of media[0].matchAll(/(?:min|max)-width:\s*([\d.]+\w*)/g)) {
          if (!largeur[0].startsWith('max') || !TAILLES_ECRAN.includes(largeur[1]))
            horsEchelle.push(`${fichier}:${ligne(contenu, media.index)} → ${media[0].trim()}`);
        }
      }
    }
    expect(horsEchelle).toEqual([]);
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
});
