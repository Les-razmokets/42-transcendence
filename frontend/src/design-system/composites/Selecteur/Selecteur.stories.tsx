import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Selecteur, type OptionSelecteur } from './Selecteur';

const meta: Meta<typeof Selecteur> = {
  title: 'Formulaires/Selecteur',
  component: Selecteur,
  parameters: { layout: 'padded' },
};
export default meta;
type Story = StoryObj<typeof Selecteur>;

const langues: OptionSelecteur[] = [
  { valeur: 'fr', libelle: 'Français' },
  { valeur: 'en', libelle: 'English' },
  { valeur: 'de', libelle: 'Deutsch' },
];

// Le Selecteur est contrôlé : la story garde la valeur, comme le fera SelecteurLangue.
function Demo({ options = langues, depart = 'fr' }: { options?: OptionSelecteur[]; depart?: string }) {
  const [valeur, setValeur] = useState(depart);
  return <Selecteur libelle="Langue" name="demo" options={options} valeur={valeur} onChange={setValeur} />;
}

export const Langues: Story = { render: () => <Demo /> };

export const DeuxOptions: Story = {
  render: () => (
    <Demo
      options={[
        { valeur: 'NLH', libelle: 'NLH' },
        { valeur: 'PLO', libelle: 'PLO' },
      ]}
      depart="NLH"
    />
  ),
};

export const LibelleLong: Story = {
  render: () => (
    <Demo
      options={[
        { valeur: 'court', libelle: 'Court' },
        { valeur: 'long', libelle: 'Un libellé nettement plus long' },
      ]}
      depart="long"
    />
  ),
};
