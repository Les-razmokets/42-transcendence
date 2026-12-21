import { describe, it, expect, afterAll } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import i18n from '@/lib/i18n';
import { LANGUES, lireLocale, valeur, type Langue } from '@/test/i18n-outils';
import { LegalPage } from './LegalPage';
import { CONTACT_LEGAL } from './contact';

/*
 * Pages légales : /privacy (type "confidentialite") et /terms (type "conditions").
 * Un seul composant, le contenu vient entièrement de legal.<type> dans les locales.
 * Contrat :
 * - un h1 = legal.<type>.titre ;
 * - la date legal.miseAJour et l'intro sont affichées ;
 * - chaque section = un h2 (titre), son texte si elle en a un, ses puces en <li> ;
 * - {{email}} est remplacé par CONTACT_LEGAL ;
 * - un lien "retour" vers "/".
 */

const TYPES = ['confidentialite', 'conditions'] as const;
type Type = (typeof TYPES)[number];

type Section = { titre: string; texte?: string; liste?: Record<string, string> };

function sections(lng: Langue, type: Type): Section[] {
  const arbre = lireLocale(lng) as unknown as { legal: Record<Type, { sections: Record<string, Section> }> };
  return Object.values(arbre.legal[type].sections);
}

const avecEmail = (texte: string) => texte.replaceAll('{{email}}', CONTACT_LEGAL);

function renderPage(type: Type) {
  return render(
    <MemoryRouter>
      <LegalPage type={type} />
    </MemoryRouter>,
  );
}

afterAll(async () => {
  await i18n.changeLanguage('fr');
});

describe.each(LANGUES)('LegalPage en %s', (lng) => {
  describe.each(TYPES)('type %s', (type) => {
    it('a le bon titre de niveau 1', async () => {
      await i18n.changeLanguage(lng);
      renderPage(type);
      expect(screen.getByRole('heading', { level: 1, name: valeur(lng, `legal.${type}.titre`) })).toBeInTheDocument();
    });

    it("affiche l'intro et la date de mise à jour", async () => {
      await i18n.changeLanguage(lng);
      renderPage(type);
      expect(screen.getByText(valeur(lng, `legal.${type}.intro`))).toBeInTheDocument();
      expect(screen.getByText(valeur(lng, 'legal.miseAJour'))).toBeInTheDocument();
    });

    it('affiche chaque section : un h2, son texte et ses puces', async () => {
      await i18n.changeLanguage(lng);
      renderPage(type);

      const titres = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
      const attendues = sections(lng, type);
      expect(titres).toEqual(attendues.map((s) => s.titre));

      const puces = screen.getAllByRole('listitem').map((li) => li.textContent);
      for (const section of attendues) {
        if (section.texte) expect(screen.getByText(avecEmail(section.texte))).toBeInTheDocument();
        for (const puce of Object.values(section.liste ?? {})) expect(puces).toContain(avecEmail(puce));
      }
    });

    it("remplace {{email}} par l'adresse de contact", async () => {
      await i18n.changeLanguage(lng);
      const { container } = renderPage(type);
      expect(container.textContent).not.toContain('{{');
      expect(container.textContent).toContain(CONTACT_LEGAL);
    });

    it('a un lien retour vers "/"', async () => {
      await i18n.changeLanguage(lng);
      renderPage(type);
      const lien = screen.getByRole('link', { name: valeur(lng, 'legal.retour') });
      expect(lien).toHaveAttribute('href', '/');
    });
  });
});

describe('LegalPage, structure', () => {
  it('les puces sont dans une vraie liste', async () => {
    await i18n.changeLanguage('fr');
    renderPage('confidentialite');
    const listes = screen.getAllByRole('list');
    expect(listes.length).toBeGreaterThan(0);
    for (const liste of listes) expect(within(liste).getAllByRole('listitem').length).toBeGreaterThan(0);
  });

  it("l'adresse de contact est sur le domaine réservé .example", () => {
    expect(CONTACT_LEGAL).toMatch(/^[^@\s]+@[^@\s]+\.example$/);
  });
});
