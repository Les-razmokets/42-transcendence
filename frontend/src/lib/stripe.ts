import { loadStripe, type Appearance } from '@stripe/stripe-js';

export const stripePromise = loadStripe(import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY);

function token(nom: string): string {
    return getComputedStyle(document.documentElement).getPropertyValue(nom).trim();
}

export const apparenceStripe: Appearance = {
    theme: 'night',
    variables: {
        colorPrimary: token('--bordure-forte'),
        colorBackground: token('--fond-surface'),
        colorText: token('--texte-principal'),
        colorTextSecondary: token('--texte-secondaire'),
        colorDanger: token('--texte-erreur'),
        fontFamily: token('--police-interface'),
        borderRadius: token('--rayon-m')
    },
    rules: {
        '.Input': { border: `1px solid ${token('--bordure-defaut')}`, boxShadow: 'none' },
        '.Input:focus': { border: `1px solid ${token('--bordure-forte')}`, boxShadow: 'none' },
        '.Tab': { border: `1px solid ${token('--bordure-defaut')}`, boxShadow: 'none' },
        '.Tab--selected': { borderColor: token('--bordure-forte') },
    },
}