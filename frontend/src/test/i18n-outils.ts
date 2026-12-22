// Outils partagés par les tests i18n (TSK-78).
//
// Contrat que l'implémentation doit respecter pour que ces tests passent :
// - le sélecteur de langue a un nom accessible « Langue », « Language » ou « Sprache »
//   (label, aria-label ou aria-labelledby) ;
// - c'est soit un <select>, soit un bouton qui ouvre une liste dont chaque entrée a le
//   rôle option / menuitem / menuitemradio / radio ;
// - chaque langue est écrite dans sa propre langue : « Français », « English », « Deutsch ».
// Si vous changez ce contrat, changez-le ICI, une seule fois.
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { screen } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { LANGUAGES, type Language } from '@transcendence/shared';

// Les langues testées viennent de shared : une langue ajoutée est testée d'office.
export const LANGUES = LANGUAGES;
export type Langue = Language;

// Les noms ATTENDUS, écrits en dur exprès : si le code affiche un mauvais nom,
// le test le voit. Record<Langue, …> oblige à ajouter celui d'une nouvelle langue.
export const NOMS_LANGUES: Record<Langue, string> = {
  fr: 'Français',
  en: 'English',
  de: 'Deutsch',
};

type Arbre = { [cle: string]: string | Arbre };

const dossierLocales = resolve(dirname(fileURLToPath(import.meta.url)), '../locales');

export function cheminLocale(lng: Langue): string {
  return resolve(dossierLocales, `${lng}.json`);
}

/** Lit un fichier de traduction ; renvoie null s'il n'existe pas (le test échoue proprement). */
export function lireLocale(lng: Langue): Arbre | null {
  const chemin = cheminLocale(lng);
  if (!existsSync(chemin)) return null;
  return JSON.parse(readFileSync(chemin, 'utf8')) as Arbre;
}

/** { 'connexion.titre': 'Connexion', ... } */
export function aplatir(arbre: Arbre, prefixe = ''): Record<string, unknown> {
  const plat: Record<string, unknown> = {};
  for (const [cle, valeur] of Object.entries(arbre)) {
    const chemin = prefixe ? `${prefixe}.${cle}` : cle;
    if (valeur !== null && typeof valeur === 'object') Object.assign(plat, aplatir(valeur, chemin));
    else plat[chemin] = valeur;
  }
  return plat;
}

export function valeur(lng: Langue, chemin: string): string {
  const arbre = lireLocale(lng);
  if (!arbre) throw new Error(`${lng}.json est introuvable`);
  const v = aplatir(arbre)[chemin];
  if (typeof v !== 'string') throw new Error(`${lng}.json n'a pas de clé ${chemin}`);
  return v;
}

const ROLES_OPTION = ['option', 'menuitem', 'menuitemradio', 'radio'] as const;
const NOM_SELECTEUR = /^(langue|language|sprache)$/i;

export function trouverSelecteur(): HTMLElement {
  return screen.getByLabelText(NOM_SELECTEUR);
}

async function ouvrir(user: UserEvent): Promise<HTMLElement> {
  const selecteur = trouverSelecteur();
  if (!(selecteur instanceof HTMLSelectElement)) await user.click(selecteur);
  return selecteur;
}

function trouverOption(nom: string): HTMLElement | null {
  for (const role of ROLES_OPTION) {
    const trouve = screen.queryByRole(role, { name: nom });
    if (trouve) return trouve;
  }
  return null;
}

/** Noms des 3 langues tels qu'affichés dans le sélecteur ouvert. */
export async function optionsVisibles(user: UserEvent): Promise<string[]> {
  const selecteur = await ouvrir(user);
  if (selecteur instanceof HTMLSelectElement)
    return Array.from(selecteur.options).map((o) => o.textContent?.trim() ?? '');
  return Object.values(NOMS_LANGUES).filter((nom) => trouverOption(nom) !== null);
}

export async function choisirLangue(user: UserEvent, lng: Langue): Promise<void> {
  const nom = NOMS_LANGUES[lng];
  const selecteur = await ouvrir(user);
  if (selecteur instanceof HTMLSelectElement) {
    await user.selectOptions(selecteur, nom);
    return;
  }
  const option = trouverOption(nom);
  if (!option) throw new Error(`Option « ${nom} » introuvable dans le sélecteur`);
  await user.click(option);
}

/** Un texte qui ressemble à une clé i18n brute : « lobby.complete », « admin.ecranTables.ouvrir ». */
export const CLE_BRUTE = /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9_]+)+$/;
