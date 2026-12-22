import { describe, it, expect, vi, beforeEach } from 'vitest';
import { request, ApiError } from '@/lib/api';
import { getStats, lienExport, type FiltresStats } from './api';
import { cleErreurStats } from './errors';

vi.mock('@/lib/api', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/lib/api')>()),
	request: vi.fn(),
}));

beforeEach(() => vi.mocked(request).mockReset());

// aucun filtre : le backend prend alors ses valeurs par defaut (30 derniers jours, toutes les tables)
const FILTRES_VIDES: FiltresStats = { du: '', au: '', table: '' };

const tousLesFiltres: FiltresStats = { du: '2026-12-01', au: '2026-12-19', table: 'table-1' };

describe('getStats', () => {
	it("sans filtre, n'envoie aucun parametre (30 derniers jours cote backend)", () => {
		getStats('casino-1', FILTRES_VIDES);
		expect(request).toHaveBeenCalledWith('GET', '/casinos/casino-1/stats');
	});

	it('envoie la periode et la table', () => {
		getStats('casino-1', tousLesFiltres);
		expect(request).toHaveBeenCalledWith(
			'GET',
			'/casinos/casino-1/stats?from=2026-12-01&to=2026-12-19&tableId=table-1',
		);
	});

	it("n'envoie que les filtres remplis", () => {
		getStats('casino-1', { ...FILTRES_VIDES, au: '2026-12-19' });
		expect(request).toHaveBeenCalledWith('GET', '/casinos/casino-1/stats?to=2026-12-19');
	});
});

describe('lienExport', () => {
	it('pointe vers le CSV avec les memes filtres que les stats', () => {
		expect(lienExport('casino-1', tousLesFiltres)).toBe(
			'/api/casinos/casino-1/stats/export?from=2026-12-01&to=2026-12-19&tableId=table-1',
		);
	});
});

describe('cleErreurStats', () => {
	it.each([
		[400, 'admin.ecranStats.erreurPeriode'],
		[404, 'admin.ecranStats.erreurIntrouvable'],
		[429, 'admin.ecranStats.erreurTropDeTentatives'],
		[500, 'admin.ecranStats.erreurServeur'],
	])('code %i -> %s', (code, cle) => {
		expect(cleErreurStats(new ApiError(code, 'x'))).toBe(cle);
	});

	it('erreur reseau (pas une ApiError) -> erreur serveur', () => {
		expect(cleErreurStats(new TypeError('Failed to fetch'))).toBe('admin.ecranStats.erreurServeur');
	});
});
