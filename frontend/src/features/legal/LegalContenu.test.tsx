import { describe, it, expect, afterAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import i18n from '@/lib/i18n';
import { LANGUES, lireLocale, valeur, type Langue } from '@/test/i18n-outils';
import { LegalContenu } from './LegalContenu';
import { CONTACT_LEGAL } from './contact';

/*
 * LegalContenu : le texte d'une page légale, SANS cadre.
 * Utilisé dans le compte (/account/privacy, /account/terms), où l'en-tête
 * et le menu viennent déjà de Layout + CompteLayout.
 * Contrat :
 * - même contenu que la page publique : h1, date, intro, sections, {{email}} remplacé ;
 * - pas de logo (le Layout a déjà son en-tête) ;
 * - pas de lien « retour » (le retour vient du menu / de l'en-tête téléphone).
 */

const TYPES = ['confidentialite', 'conditions'] as const;
type Type = (typeof TYPES)[number];

type Section = { titre: string; texte?: string; liste?: Record<string, string> };

function sections(lng: Langue, type: Type): Section[] {
  const arbre = lireLocale(lng) as unknown as { legal: Record<Type, { sections: Record<string, Section> }> };
  return Object.values(arbre.legal[type].sections);
}

function renderContenu(type: Type) {
  return render(
    <MemoryRouter>
      <LegalContenu type={type} />
    </MemoryRouter>,
  );
}

afterAll(async () => {
  await i18n.changeLanguage('fr');
});

describe.each(LANGUES)('LegalContenu en %s', (lng) => {
  describe.each(TYPES)('type %s', (type) => {
    it('a le bon titre de niveau 1', async () => {
      await i18n.changeLanguage(lng);
      renderContenu(type);
      expect(screen.getByRole('heading', { level: 1, name: valeur(lng, `legal.${type}.titre`) })).toBeInTheDocument();
    });

    it("affiche l'intro, la date et les titres de sections", async () => {
      await i18n.changeLanguage(lng);
      renderContenu(type);
      expect(screen.getByText(valeur(lng, `legal.${type}.intro`))).toBeInTheDocument();
      expect(screen.getByText(valeur(lng, 'legal.miseAJour'))).toBeInTheDocument();
      const titres = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
      expect(titres).toEqual(sections(lng, type).map((s) => s.titre));
    });

    it("remplace {{email}} par l'adresse de contact", async () => {
      await i18n.changeLanguage(lng);
      const { container } = renderContenu(type);
      expect(container.textContent).not.toContain('{{');
      expect(container.textContent).toContain(CONTACT_LEGAL);
    });

    it("n'a pas de lien retour", async () => {
      await i18n.changeLanguage(lng);
      renderContenu(type);
      expect(screen.queryByRole('link', { name: valeur(lng, 'legal.retour') })).not.toBeInTheDocument();
    });
  });
});

describe('LegalContenu, sans cadre', () => {
  it("n'affiche pas le logo", async () => {
    await i18n.changeLanguage('fr');
    renderContenu('confidentialite');
    expect(screen.queryByText('FLOOR')).not.toBeInTheDocument();
  });
});
