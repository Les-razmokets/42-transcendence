// Tests écrits avant le composant, à partir du contrat de props validé :
// libelle (nom accessible caché), name, options [{ valeur, libelle }], valeur, onChange(valeur),
// className fusionné et ...reste transmis au conteneur.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { Selecteur } from './Selecteur';

const langues = [
  { valeur: 'fr', libelle: 'Français' },
  { valeur: 'en', libelle: 'English' },
  { valeur: 'de', libelle: 'Deutsch' },
];

function radios() {
  return screen.getAllByRole('radio') as HTMLInputElement[];
}

// Parent minimal qui garde la valeur, comme le fera SelecteurLangue
function SelecteurControle({ depart = 'fr', auChangement = () => {} }: { depart?: string; auChangement?: (v: string) => void }) {
  const [valeur, setValeur] = useState(depart);
  return (
    <Selecteur
      libelle="Langue"
      name="langue"
      options={langues}
      valeur={valeur}
      onChange={(v) => {
        auChangement(v);
        setValeur(v);
      }}
    />
  );
}

describe('Selecteur', () => {
  describe('structure et accessibilité', () => {
    it('est un groupe de radios nommé par son libellé', () => {
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={() => {}} />);

      expect(screen.getByRole('radiogroup', { name: 'Langue' })).toBeInTheDocument();
    });

    it("n'affiche pas le libellé du groupe à l'écran (nom accessible seulement)", () => {
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={() => {}} />);

      expect(screen.queryByText('Langue')).toBeNull();
    });

    it('affiche un radio par option, nommé par le libellé de l’option, dans l’ordre', () => {
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={() => {}} />);

      const groupe = screen.getByRole('radiogroup');

      for (const nom of ['Français', 'English', 'Deutsch'])
        expect(within(groupe).getByRole('radio', { name: nom })).toBeInTheDocument();
      expect(radios().map((r) => r.closest('label')?.textContent?.trim())).toEqual(['Français', 'English', 'Deutsch']);
    });

    it('tous les radios partagent le même name', () => {
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={() => {}} />);

      expect(radios().map((r) => r.name)).toEqual(['langue', 'langue', 'langue']);
    });

    it('chaque radio porte la valeur de son option, pas son libellé', () => {
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={() => {}} />);

      expect(radios().map((r) => r.value)).toEqual(['fr', 'en', 'de']);
    });

    it('enveloppe chaque radio et son texte dans un <label>', () => {
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={() => {}} />);

      const label = screen.getByText('Deutsch').closest('label');

      expect(label).not.toBeNull();
      expect(label).toContainElement(screen.getByRole('radio', { name: 'Deutsch' }));
    });

    it('le texte visible des options utilise une classe de typo du design system', () => {
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={() => {}} />);

      expect(screen.getByText('Deutsch').className).toMatch(/\btypo-/);
    });

    it('un groupe sans options reste un groupe nommé, sans radio', () => {
      render(<Selecteur libelle="Langue" name="langue" options={[]} valeur="fr" onChange={() => {}} />);

      expect(screen.getByRole('radiogroup', { name: 'Langue' })).toBeInTheDocument();
      expect(screen.queryAllByRole('radio')).toHaveLength(0);
    });
  });

  describe('valeur sélectionnée', () => {
    it('coche seulement le radio dont la valeur vaut `valeur`', () => {
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="en" onChange={() => {}} />);

      expect(radios().map((r) => r.checked)).toEqual([false, true, false]);
    });

    it('ne coche rien si `valeur` ne correspond à aucune option', () => {
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="it" onChange={() => {}} />);

      expect(radios().every((r) => !r.checked)).toBe(true);
    });

    it('suit `valeur` quand le parent la change', () => {
      const { rerender } = render(
        <Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={() => {}} />,
      );

      rerender(<Selecteur libelle="Langue" name="langue" options={langues} valeur="de" onChange={() => {}} />);

      expect(screen.getByRole('radio', { name: 'Deutsch' })).toBeChecked();
      expect(screen.getByRole('radio', { name: 'Français' })).not.toBeChecked();
    });
  });

  describe('choix à la souris', () => {
    it('appelle onChange une fois avec la valeur de l’option cliquée (pas son libellé)', async () => {
      const auChangement = vi.fn();
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={auChangement} />);

      await userEvent.click(screen.getByRole('radio', { name: 'Deutsch' }));

      expect(auChangement).toHaveBeenCalledTimes(1);
      expect(auChangement).toHaveBeenCalledWith('de');
    });

    it('un clic sur le texte de l’option suffit', async () => {
      const auChangement = vi.fn();
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={auChangement} />);

      await userEvent.click(screen.getByText('English'));

      expect(auChangement).toHaveBeenCalledWith('en');
    });

    it("n'appelle pas onChange au clic sur l'option déjà sélectionnée", async () => {
      const auChangement = vi.fn();
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={auChangement} />);

      await userEvent.click(screen.getByRole('radio', { name: 'Français' }));

      expect(auChangement).not.toHaveBeenCalled();
    });

    it('ne change pas la sélection tout seul : valeur vient du parent', async () => {
      render(<Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={() => {}} />);

      await userEvent.click(screen.getByRole('radio', { name: 'Deutsch' }));

      expect(screen.getByRole('radio', { name: 'Français' })).toBeChecked();
      expect(screen.getByRole('radio', { name: 'Deutsch' })).not.toBeChecked();
    });

    it('avec un parent qui garde la valeur, la coche suit le choix', async () => {
      render(<SelecteurControle />);

      await userEvent.click(screen.getByRole('radio', { name: 'English' }));

      expect(screen.getByRole('radio', { name: 'English' })).toBeChecked();
      expect(radios().filter((r) => r.checked)).toHaveLength(1);
    });
  });

  describe('clavier', () => {
    it('les flèches passent à l’option suivante et appellent onChange avec sa valeur', async () => {
      const auChangement = vi.fn();
      render(<SelecteurControle auChangement={auChangement} />);

      screen.getByRole('radio', { name: 'Français' }).focus();
      await userEvent.keyboard('{ArrowRight}');

      expect(auChangement).toHaveBeenLastCalledWith('en');
      expect(screen.getByRole('radio', { name: 'English' })).toBeChecked();
    });
  });

  describe('props transmises', () => {
    it('fusionne className avec ses propres classes au lieu de la remplacer', () => {
      render(
        <Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={() => {}} className="extra" />,
      );

      const groupe = screen.getByRole('radiogroup');

      expect(groupe).toHaveClass('extra');
      expect(groupe.classList.length).toBeGreaterThan(1);
    });

    it('transmet les autres attributs au conteneur', () => {
      render(
        <Selecteur libelle="Langue" name="langue" options={langues} valeur="fr" onChange={() => {}} id="choix-langue" data-zone="entete" />,
      );

      const groupe = screen.getByRole('radiogroup');

      expect(groupe).toHaveAttribute('id', 'choix-langue');
      expect(groupe).toHaveAttribute('data-zone', 'entete');
    });

    it('deux sélecteurs avec des name différents ne se mélangent pas', async () => {
      render(
        <div>
          <Selecteur libelle="Langue" name="a" options={langues} valeur="fr" onChange={() => {}} />
          <Selecteur libelle="Autre" name="b" options={langues} valeur="de" onChange={() => {}} />
        </div>,
      );

      const [premier, second] = screen.getAllByRole('radiogroup');

      expect(within(premier).getByRole('radio', { name: 'Français' })).toBeChecked();
      expect(within(second).getByRole('radio', { name: 'Deutsch' })).toBeChecked();
    });
  });
});
