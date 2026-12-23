import { describe, it, expect } from 'vitest';
import '@/lib/i18n';
import {
	decalerJour,
	formaterJour,
	formaterPourcentage,
	JOURS_DEFAUT,
	JOURS_MAX,
	nombreDeJours,
	periodeParDefaut,
	periodeValide,
	proportion,
} from './calculs';

describe('decalerJour', () => {
	it('avance et recule dans le meme mois', () => {
		expect(decalerJour('2026-12-10', 5)).toBe('2026-12-15');
		expect(decalerJour('2026-12-10', -5)).toBe('2026-12-05');
		expect(decalerJour('2026-12-10', 0)).toBe('2026-12-10');
	});

	it('change de mois dans les deux sens', () => {
		expect(decalerJour('2026-11-30', 1)).toBe('2026-12-01');
		expect(decalerJour('2026-12-01', -1)).toBe('2026-11-30');
		expect(decalerJour('2026-01-31', 1)).toBe('2026-02-01');   // mois de 31 jours
	});

	it("change d'annee dans les deux sens", () => {
		expect(decalerJour('2026-12-31', 1)).toBe('2027-01-01');
		expect(decalerJour('2027-01-01', -1)).toBe('2026-12-31');
	});

	it('connait la fin de fevrier, y compris les annees bissextiles', () => {
		expect(decalerJour('2026-02-28', 1)).toBe('2026-03-01');   // 2026 : 28 jours
		expect(decalerJour('2028-02-28', 1)).toBe('2028-02-29');   // 2028 : bissextile
	});

	it("traverse les changements d'heure sans sauter ni repeter de jour", () => {
		expect(decalerJour('2026-03-28', 2)).toBe('2026-03-30');   // heure d'ete (29 mars)
		expect(decalerJour('2026-10-24', 2)).toBe('2026-10-26');   // heure d'hiver (25 octobre)
	});
});

describe('nombreDeJours', () => {
	it('compte les deux bornes', () => {
		expect(nombreDeJours('2026-12-20', '2026-12-20')).toBe(1);
		expect(nombreDeJours('2026-12-01', '2026-12-30')).toBe(30);
	});

	it("compte juste a travers un changement de mois et un changement d'heure", () => {
		expect(nombreDeJours('2026-11-25', '2026-12-05')).toBe(11);
		expect(nombreDeJours('2026-03-28', '2026-03-30')).toBe(3);
	});

	it('donne un nombre <= 0 si le debut est apres la fin', () => {
		expect(nombreDeJours('2026-12-20', '2026-12-19')).toBe(0);
	});
});

describe('periodeValide', () => {
	it('accepte 92 jours (la limite du backend) et refuse 93', () => {
		const du = '2026-01-01';
		expect(periodeValide(du, decalerJour(du, JOURS_MAX - 1))).toBe(true);    // 92 jours
		expect(periodeValide(du, decalerJour(du, JOURS_MAX))).toBe(false);       // 93 jours
	});

	it('accepte une periode d un seul jour', () => {
		expect(periodeValide('2026-12-20', '2026-12-20')).toBe(true);
	});

	it('refuse un debut apres la fin', () => {
		expect(periodeValide('2026-12-20', '2026-12-19')).toBe(false);
	});

	it('refuse une date vide (champ efface ou saisie incomplete)', () => {
		expect(periodeValide('', '2026-12-19')).toBe(false);
		expect(periodeValide('2026-12-01', '')).toBe(false);
	});
});

describe('periodeParDefaut', () => {
	it('donne les 30 dernieres journees de casino, aujourd hui compris', () => {
		const { du, au } = periodeParDefaut(new Date('2026-12-21T12:00:00+01:00'));   // midi, heure suisse
		expect(au).toBe('2026-12-21');
		expect(du).toBe('2026-11-22');
		expect(nombreDeJours(du, au)).toBe(JOURS_DEFAUT);
	});

	it('avant 5 h du matin, la journee de casino est encore celle de la veille', () => {
		const { du, au } = periodeParDefaut(new Date('2026-12-21T03:00:00+01:00'));   // 3 h, heure suisse
		expect(au).toBe('2026-12-20');
		expect(du).toBe('2026-11-21');
	});
});

describe('formaterPourcentage', () => {
	it('arrondit a l unite et ajoute le signe %', () => {
		// \s : l'espace avant % depend de la langue et de la version de Node
		expect(formaterPourcentage(0.07)).toMatch(/^7\s?%$/);
		expect(formaterPourcentage(0.666)).toMatch(/^67\s?%$/);
		expect(formaterPourcentage(0)).toMatch(/^0\s?%$/);
	});
});

describe('formaterJour', () => {
	it('affiche jour, mois et annee, sans decalage de fuseau', () => {
		// le separateur (point, barre…) depend de la langue : on verifie seulement l'ordre
		expect(formaterJour('2026-12-20')).toMatch(/^20\D12\D2026$/);
		expect(formaterJour('2026-01-01')).toMatch(/^01\D01\D2026$/);
	});
});

describe('proportion', () => {
	it('regle de trois bornee entre 0 et 100', () => {
		expect(proportion(50, 200)).toBe(25);
		expect(proportion(200, 200)).toBe(100);
		expect(proportion(-30, 200)).toBe(0);   // net negatif : barre vide
	});

	it('max a 0 : pas de division par zero', () => {
		expect(proportion(0, 0)).toBe(0);
	});
});
