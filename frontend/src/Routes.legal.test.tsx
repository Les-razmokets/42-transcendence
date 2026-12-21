import { describe, it, expect } from 'vitest';
import type { RouteObject } from 'react-router';
import { router } from './Routes';
import { SafeRoute } from './SafeRoute';
import { Layout } from './Layout';
import { CompteLayout } from './features/account/CompteLayout';
import { LegalPage } from './features/legal/LegalPage';
import { LegalContenu } from './features/legal/LegalContenu';

/*
 * Pages légales, deux façons d'y arriver :
 *
 * - /privacy et /terms : publiques. Un visiteur les lit avant de créer son
 *   compte (lien sur /register et /signup/42). Page autonome (LegalPage).
 *
 * - /account/privacy et /account/terms : depuis le menu « Mon compte ».
 *   On reste dans l'application : protégées (SafeRoute), dans Layout et
 *   CompteLayout, et sur téléphone l'en-tête montre le titre de la page
 *   avec un retour vers /account (handle, comme informations/parametres).
 *   On n'affiche que le contenu (LegalContenu), sans le cadre logo + bandes.
 *
 * On cherche les routes dans la vraie config du routeur, par chemin COMPLET
 * (il y a deux routes "privacy" : la publique et celle du compte).
 */

type Trouvee = { route: RouteObject; parents: RouteObject[] };

function joindre(base: string, path?: string): string {
  if (!path) return base;
  if (path.startsWith('/')) return path;
  return `${base.replace(/\/$/, '')}/${path}`;
}

function trouver(
  routes: RouteObject[],
  chemin: string,
  base = '',
  parents: RouteObject[] = [],
): Trouvee | null {
  for (const route of routes) {
    const complet = joindre(base, route.path);
    if (route.path && complet === chemin) return { route, parents };
    const dedans = route.children && trouver(route.children, chemin, complet, [...parents, route]);
    if (dedans) return dedans;
  }
  return null;
}

const typeDe = (route: RouteObject) => (route.element as { type?: unknown } | undefined)?.type;
const propsDe = (route: RouteObject) => (route.element as { props?: Record<string, unknown> } | undefined)?.props;
const routes = () => router.routes as RouteObject[];

describe.each([
  ['/privacy', 'confidentialite'],
  ['/terms', 'conditions'],
])('route publique %s', (chemin, type) => {
  it('existe et affiche LegalPage avec le bon type', () => {
    const trouvee = trouver(routes(), chemin);
    expect(trouvee).not.toBeNull();
    expect(typeDe(trouvee!.route)).toBe(LegalPage);
    expect(propsDe(trouvee!.route)).toMatchObject({ type });
  });

  it("est publique : aucun parent n'est SafeRoute", () => {
    const trouvee = trouver(routes(), chemin);
    expect(trouvee).not.toBeNull();
    expect(trouvee!.parents.map(typeDe)).not.toContain(SafeRoute);
  });

  it("n'est pas dans le Layout de l'application", () => {
    const trouvee = trouver(routes(), chemin);
    expect(trouvee).not.toBeNull();
    expect(trouvee!.parents.map(typeDe)).not.toContain(Layout);
  });
});

describe.each([
  ['/account/privacy', 'confidentialite'],
  ['/account/terms', 'conditions'],
])('route du compte %s', (chemin, type) => {
  it('existe et affiche seulement le contenu (LegalContenu) avec le bon type', () => {
    const trouvee = trouver(routes(), chemin);
    expect(trouvee).not.toBeNull();
    expect(typeDe(trouvee!.route)).toBe(LegalContenu);
    expect(propsDe(trouvee!.route)).toMatchObject({ type });
  });

  it('est protégée : un parent est SafeRoute', () => {
    const trouvee = trouver(routes(), chemin);
    expect(trouvee).not.toBeNull();
    expect(trouvee!.parents.map(typeDe)).toContain(SafeRoute);
  });

  it("est dans Layout puis CompteLayout (en-tête de l'app + menu du compte)", () => {
    const trouvee = trouver(routes(), chemin);
    expect(trouvee).not.toBeNull();
    const types = trouvee!.parents.map(typeDe);
    expect(types).toContain(Layout);
    expect(types).toContain(CompteLayout);
    expect(types.indexOf(Layout)).toBeLessThan(types.indexOf(CompteLayout));
  });

  it('se déclare écran mobile : titre de la page, « Mon compte », retour vers /account', () => {
    const trouvee = trouver(routes(), chemin);
    expect(trouvee).not.toBeNull();
    expect(trouvee!.route.handle).toEqual({
      titre: `legal.${type}.titre`,
      details: 'entete.monCompte',
      retour: '/account',
    });
  });
});
