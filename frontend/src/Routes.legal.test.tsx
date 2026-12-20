import { describe, it, expect } from 'vitest';
import type { RouteObject } from 'react-router';
import { router } from './Routes';
import { SafeRoute } from './SafeRoute';
import { LegalPage } from './features/legal/LegalPage';

/*
 * /privacy et /terms doivent être lisibles SANS être connecté :
 * un visiteur les lit avant de créer son compte (lien sur /register).
 * On cherche la route dans la vraie config du routeur et on vérifie
 * qu'aucun de ses parents n'est SafeRoute.
 */

type Trouvee = { route: RouteObject; parents: RouteObject[] };

function trouver(routes: RouteObject[], chemin: string, parents: RouteObject[] = []): Trouvee | null {
  for (const route of routes) {
    if (route.path === chemin || route.path === `/${chemin}`) return { route, parents };
    const dedans = route.children && trouver(route.children, chemin, [...parents, route]);
    if (dedans) return dedans;
  }
  return null;
}

const typeDe = (route: RouteObject) => (route.element as { type?: unknown } | undefined)?.type;
const propsDe = (route: RouteObject) => (route.element as { props?: Record<string, unknown> } | undefined)?.props;

describe.each([
  ['privacy', 'confidentialite'],
  ['terms', 'conditions'],
])('route /%s', (chemin, type) => {
  it('existe et affiche LegalPage avec le bon type', () => {
    const trouvee = trouver(router.routes as RouteObject[], chemin);
    expect(trouvee).not.toBeNull();
    expect(typeDe(trouvee!.route)).toBe(LegalPage);
    expect(propsDe(trouvee!.route)).toMatchObject({ type });
  });

  it("est publique : aucun parent n'est SafeRoute", () => {
    const trouvee = trouver(router.routes as RouteObject[], chemin);
    expect(trouvee).not.toBeNull();
    expect(trouvee!.parents.map(typeDe)).not.toContain(SafeRoute);
  });
});
