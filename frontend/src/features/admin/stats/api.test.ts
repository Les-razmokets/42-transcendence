import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { request, ApiError } from '@/lib/api';
import { getStats, lienExport, telechargerExport, type FiltresStats } from './api';
import { cleErreurExport, cleErreurStats } from './errors';

vi.mock('@/lib/api', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/lib/api')>()),
	request: vi.fn(),
}));

beforeEach(() => vi.mocked(request).mockReset());

afterEach(() => {
	vi.unstubAllGlobals();
});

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

describe('telechargerExport', () => {
	it('demande le CSV avec le cookie, et lit le nom du fichier dans Content-Disposition', async () => {
		const faux = vi.fn().mockResolvedValue(new Response('jour;reservations\n', {
			status: 200,
			headers: { 'content-disposition': 'attachment; filename="stats_2026-12-01_2026-12-19.csv"' },
		}));
		vi.stubGlobal('fetch', faux);

		const { contenu, nom } = await telechargerExport('casino-1', tousLesFiltres);

		expect(faux).toHaveBeenCalledWith(
			'/api/casinos/casino-1/stats/export?from=2026-12-01&to=2026-12-19&tableId=table-1',
			{ credentials: 'include' },
		);
		expect(nom).toBe('stats_2026-12-01_2026-12-19.csv');
		expect(await contenu.text()).toBe('jour;reservations\n');
	});

	it('sans Content-Disposition, nomme le fichier stats.csv', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('x', { status: 200 })));

		const { nom } = await telechargerExport('casino-1', FILTRES_VIDES);

		expect(nom).toBe('stats.csv');
	});

	it('lance une ApiError avec le code si le backend refuse', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 429 })));

		await expect(telechargerExport('casino-1', FILTRES_VIDES)).rejects.toMatchObject({ status: 429 });
	});
});

describe('cleErreurStats', () => {
	it.each([
		[400, 'admin.ecranStats.erreurPeriode'],
		[401, 'admin.ecranStats.erreurSession'],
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

describe('cleErreurExport', () => {
	it('garde les messages precis, et remplace le message general par celui de l export', () => {
		expect(cleErreurExport(new ApiError(429, 'x'))).toBe('admin.ecranStats.erreurTropDeTentatives');
		expect(cleErreurExport(new ApiError(401, 'x'))).toBe('admin.ecranStats.erreurSession');
		expect(cleErreurExport(new ApiError(500, 'x'))).toBe('admin.ecranStats.erreurExport');
		expect(cleErreurExport(new TypeError('Failed to fetch'))).toBe('admin.ecranStats.erreurExport');
	});
});
