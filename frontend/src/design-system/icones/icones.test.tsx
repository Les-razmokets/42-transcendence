import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Icone } from './icones';
import { icones } from './icones.data';
import styles from './Icone.module.css';

describe('Icone', () => {
  it('est annoncée comme une image quand elle a un libellé', () => {
    render(<Icone nom="carte" libelle="Paiement par carte" />);

    expect(screen.getByRole('img', { name: 'Paiement par carte' })).toBeInTheDocument();
  });

  it("est cachée aux lecteurs d'écran sans libellé", () => {
    const { container } = render(<Icone nom="carte" />);

    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('est en taille l par défaut', () => {
    const { container } = render(<Icone nom="carte" />);

    expect(container.querySelector('svg')).toHaveClass(styles.l);
  });

  it.each(['s', 'm', 'l'] as const)('applique la classe de la taille %s', (taille) => {
    const { container } = render(<Icone nom="carte" taille={taille} />);

    expect(container.querySelector('svg')).toHaveClass(styles[taille]);
  });

  it('dessine le tracé correspondant au nom', () => {
    const { container } = render(<Icone nom="carte" />);

    expect(container.querySelector('path')).toHaveAttribute('d', icones.carte);
  });
});
