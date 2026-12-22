// Fiche d'évaluation : validation front ET back. Ce qu'un admin voit dans le
// formulaire de table quand le nom est trop long (50 caractères au plus) :
//  - le champ ne laisse pas taper plus de 50 caractères ;
//  - une table créée AVANT la règle, avec un nom plus long, ne peut pas être
//    enregistrée telle quelle : un message traduit dit pourquoi, et rien n'est envoyé ;
//  - le message donne la vraie limite (50), pas un autre nombre du formulaire.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '@/lib/i18n';
import { FormulaireTable } from './FormulaireTable';
import type { ChampsTable } from './formulaire';

// jsdom ne connait pas showModal() / close() de <dialog> : on les imite,
// comme dans Modale.test.tsx et CasinoTablesPage.test.tsx
HTMLDialogElement.prototype.showModal = function () {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close = function () {
  if (!this.hasAttribute('open'))
    return;
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
};

const tableAvec = (nom: string): ChampsTable => ({
  nom,
  variante: 'TEXAS_HOLDEM',
  petiteBlinde: '1',
  grosseBlinde: '2',
  places: '9',
});

function ouvrir(initial: ChampsTable) {
  const onValider = vi.fn<(config: unknown) => Promise<void>>().mockResolvedValue();
  render(
    <FormulaireTable
      titre="Modifier la table"
      libelleValider="Enregistrer"
      libelleEnCours="Enregistrement…"
      initial={initial}
      action="modification"
      onClose={() => {}}
      onValider={onValider}
    />,
  );
  return { onValider };
}

const enregistrer = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Enregistrer' }));

describe('FormulaireTable : nom de 50 caractères au plus', () => {
  it('le champ ne laisse pas taper plus de 50 caractères', async () => {
    const user = userEvent.setup();
    ouvrir(tableAvec(''));

    const champ = screen.getByLabelText('Nom');
    await user.type(champ, 'x'.repeat(60));

    expect(champ).toHaveValue('x'.repeat(50));
  });

  it('50 caractères : la table est enregistrée avec ce nom', async () => {
    const user = userEvent.setup();
    const { onValider } = ouvrir(tableAvec('x'.repeat(50)));

    await enregistrer(user);

    expect(onValider).toHaveBeenCalledTimes(1);
    expect(onValider.mock.calls[0][0]).toMatchObject({ name: 'x'.repeat(50) });
  });

  it('un nom déjà trop long : message visible, et rien n’est envoyé', async () => {
    const user = userEvent.setup();
    const { onValider } = ouvrir(tableAvec('x'.repeat(51)));

    await enregistrer(user);

    expect(await screen.findByText(/50/)).toBeInTheDocument();
    expect(onValider).not.toHaveBeenCalled();
  });

  it('le message donne la limite du nom (50), pas le nombre de places (10)', async () => {
    const user = userEvent.setup();
    ouvrir(tableAvec('x'.repeat(51)));

    await enregistrer(user);

    const message = await screen.findByText(/50/);
    expect(message.textContent).not.toMatch(/\b10\b/);
    expect(message.textContent).not.toContain('{{');
  });

  it.each(['fr', 'en', 'de'])('le message est traduit (%s)', async (langue) => {
    await i18n.changeLanguage(langue);
    const user = userEvent.setup();
    ouvrir(tableAvec('x'.repeat(51)));

    await enregistrer(user);

    const message = await screen.findByText(/50/);
    expect(message.textContent).not.toContain('{{');
    expect(message.textContent).not.toContain('admin.ecranTables');
  });
});
