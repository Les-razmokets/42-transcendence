import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router';
import '@/lib/i18n';
import { ApiError } from '@/lib/api';
import { formaterPrix } from '@/lib/format';
import { WS_EVENTS, type CasinoStats, type Table } from '@transcendence/shared';
import { CasinoStatsPage } from './CasinoStatsPage';
import { getStats, telechargerExport } from './api';
import { getTables } from '../tables/api';
import { roomStaff } from '../useStaffRoom';
import { formaterPourcentage, periodeParDefaut } from './calculs';

vi.mock('./api', async (importOriginal) => ({
	...(await importOriginal<typeof import('./api')>()),
	getStats: vi.fn(),
	telechargerExport: vi.fn(),
}));
vi.mock('../tables/api', () => ({ getTables: vi.fn() }));

// jsdom ne connait pas showModal() / close() de <dialog> : on les imite
HTMLDialogElement.prototype.showModal = function () {
	this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close = function () {
	if (!this.hasAttribute('open'))
		return;
	this.removeAttribute('open');
	this.dispatchEvent(new Event('close'));
};

// jsdom ne connait pas non plus les adresses « blob: » : on les imite
URL.createObjectURL = vi.fn(() => 'blob:stats');
URL.revokeObjectURL = vi.fn();

// fausse socket : on garde les ecouteurs pour declencher les evenements a la main
const ecouteurs = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>());
vi.mock('@/lib/socket', () => ({
	socket: {
		on: vi.fn((nom: string, f: (...args: unknown[]) => void) => { ecouteurs.set(nom, f); }),
		off: vi.fn((nom: string) => { ecouteurs.delete(nom); }),
		connected: true,
	},
}));

async function emettre(nom: string, ...args: unknown[]) {
	await act(async () => { ecouteurs.get(nom)?.(...args); });
}

// getByText remplace les espaces speciales de la page (insecables, fines) par des espaces normales,
// mais pas celles du texte cherche : on fait pareil, pour comparer la meme chose
function texte(s: string): string {
	return s.replace(/\s+/g, ' ');
}

async function rejoindreSalle() {
	await act(async () => { roomStaff.dispatchEvent(new Event('rejointe')); });
}

const stats: CasinoStats = {
	totals: { reservations: 42, collected: 840000, refunded: 30000, net: 810000, noShowRate: 0.07 },
	byDay: [],
	byTable: [],
	byStatus: [],
};

const tables = [
	{ id: 'table-1', name: 'Table centrale' },
	{ id: 'table-2', name: 'Table du fond' },
] as Table[];

function renderPage() {
	return render(
		<MemoryRouter initialEntries={['/admin/casinos/casino-1/stats']}>
			<Routes>
				<Route path="/admin/casinos/:casinoId/stats" element={<CasinoStatsPage />} />
			</Routes>
		</MemoryRouter>,
	);
}

async function confirmerExport() {
	await userEvent.click(screen.getByRole('button', { name: 'Exporter en CSV' }));
	await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Télécharger' }));
}

beforeEach(() => {
	ecouteurs.clear();
	vi.mocked(getStats).mockReset().mockResolvedValue(stats);
	vi.mocked(getTables).mockReset().mockResolvedValue(tables);
	vi.mocked(telechargerExport).mockReset().mockResolvedValue({ contenu: new Blob(['x']), nom: 'stats.csv' });
});

afterEach(() => {
	vi.useRealTimers();
});

describe('CasinoStatsPage', () => {
	it('charge les 30 derniers jours et affiche les 5 chiffres', async () => {
		renderPage();

		expect(await screen.findByText('42')).toBeInTheDocument();
		// formaterPrix / formaterPourcentage dans l'attendu : le resultat depend de la version de Node
		expect(screen.getByText(texte(formaterPrix(840000)))).toBeInTheDocument();
		expect(screen.getByText(texte(formaterPrix(30000)))).toBeInTheDocument();
		expect(screen.getByText(texte(formaterPrix(810000)))).toBeInTheDocument();
		expect(screen.getByText(texte(formaterPourcentage(0.07)))).toBeInTheDocument();
		expect(getStats).toHaveBeenCalledWith('casino-1', { ...periodeParDefaut(new Date()), table: '' });
	});

	it("affiche « Chargement… » tant que la premiere reponse n'est pas arrivee", async () => {
		vi.mocked(getStats).mockReturnValue(new Promise(() => {}));   // ne repond jamais
		renderPage();

		expect(screen.getByRole('status')).toHaveTextContent('Chargement des statistiques…');
	});

	it("changer de filtre cache les anciens chiffres jusqu'a la nouvelle reponse", async () => {
		renderPage();
		await screen.findByText('42');
		await screen.findByRole('option', { name: 'Table du fond' });

		vi.mocked(getStats).mockReturnValue(new Promise(() => {}));   // la 2e requete reste en route
		await userEvent.selectOptions(screen.getByLabelText('Table'), 'Table du fond');

		expect(screen.queryByText('42')).not.toBeInTheDocument();
		expect(screen.getByRole('status')).toHaveTextContent('Chargement des statistiques…');
	});

	it('choisir une table recharge les stats avec son id', async () => {
		renderPage();
		await screen.findByText('42');
		await screen.findByRole('option', { name: 'Table du fond' });

		await userEvent.selectOptions(screen.getByLabelText('Table'), 'Table du fond');

		expect(getStats).toHaveBeenLastCalledWith('casino-1', expect.objectContaining({ table: 'table-2' }));
	});

	it('periode invalide : message, et aucune nouvelle requete', async () => {
		renderPage();
		await screen.findByText('42');

		fireEvent.change(screen.getByLabelText('Du'), { target: { value: '2099-01-01' } });

		expect(screen.getByText(/Période invalide/)).toBeInTheDocument();
		expect(screen.queryByText('42')).not.toBeInTheDocument();
		expect(screen.queryByRole('status')).not.toBeInTheDocument();   // pas de « Chargement » non plus
		expect(getStats).toHaveBeenCalledTimes(1);
	});

	it('affiche le message traduit si le backend refuse (429)', async () => {
		vi.mocked(getStats).mockRejectedValue(new ApiError(429, 'Too Many Requests'));
		renderPage();

		expect(await screen.findByText('Trop de requêtes, réessaie dans quelques minutes.')).toBeInTheDocument();
		expect(screen.queryByRole('status')).not.toBeInTheDocument();
	});

	it('si la liste des tables echoue : message, et les chiffres de tout le casino quand meme', async () => {
		vi.mocked(getTables).mockRejectedValue(new TypeError('Failed to fetch'));
		renderPage();

		expect(await screen.findByText(/Liste des tables indisponible/)).toBeInTheDocument();
		expect(await screen.findByText('42')).toBeInTheDocument();
	});

	it('la mesure des graphiques est gardee quand on change de filtre', async () => {
		renderPage();
		await screen.findByText('42');
		await screen.findByRole('option', { name: 'Table du fond' });

		await userEvent.click(screen.getByRole('radio', { name: 'Réservations' }));
		await userEvent.selectOptions(screen.getByLabelText('Table'), 'Table du fond');

		// apres le chargement des nouveaux chiffres, toujours « Réservations »
		expect(await screen.findByRole('radio', { name: 'Réservations' })).toBeChecked();
	});

	describe('export', () => {
		it('demande confirmation, puis telecharge le fichier avec son nom', async () => {
			const clic = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
			renderPage();
			await screen.findByText('42');

			await userEvent.click(screen.getByRole('button', { name: 'Exporter en CSV' }));
			expect(telechargerExport).not.toHaveBeenCalled();   // rien tant qu'on n'a pas confirme

			await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Télécharger' }));

			await waitFor(() => expect(clic).toHaveBeenCalledTimes(1));
			expect(telechargerExport).toHaveBeenCalledWith('casino-1', { ...periodeParDefaut(new Date()), table: '' });
			expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
			clic.mockRestore();
		});

		it('annuler ne telecharge rien', async () => {
			renderPage();
			await screen.findByText('42');

			await userEvent.click(screen.getByRole('button', { name: 'Exporter en CSV' }));
			await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Annuler' }));

			expect(telechargerExport).not.toHaveBeenCalled();
			expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
		});

		it('affiche un message si la session a expire (401)', async () => {
			vi.mocked(telechargerExport).mockRejectedValue(new ApiError(401, 'Unauthorized'));
			renderPage();
			await screen.findByText('42');

			await confirmerExport();

			expect(await screen.findByText('Ta session a expiré, reconnecte-toi.')).toBeInTheDocument();
		});

		it("affiche un message d'export si le serveur echoue (500)", async () => {
			vi.mocked(telechargerExport).mockRejectedValue(new ApiError(500, 'Internal Server Error'));
			renderPage();
			await screen.findByText('42');

			await confirmerExport();

			expect(await screen.findByText("L'export a échoué, réessaie plus tard.")).toBeInTheDocument();
			expect(screen.getByText('42')).toBeInTheDocument();   // les chiffres restent affiches
		});
	});

	describe('en direct', () => {
		it('stats:changed de ce casino : recharge 2 s apres, une seule fois pour une rafale, sans clignoter', async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			vi.mocked(getStats)
				.mockResolvedValueOnce(stats)
				.mockResolvedValueOnce({ ...stats, totals: { ...stats.totals, reservations: 43 } });
			renderPage();
			await screen.findByText('42');

			await emettre(WS_EVENTS.STATS_CHANGED, { casinoId: 'casino-1' });
			await emettre(WS_EVENTS.STATS_CHANGED, { casinoId: 'casino-1' });
			await emettre(WS_EVENTS.STATS_CHANGED, { casinoId: 'casino-1' });
			expect(getStats).toHaveBeenCalledTimes(1);   // pas encore : on attend la fin des 2 s

			await act(async () => { vi.advanceTimersByTime(2000); });

			expect(await screen.findByText('43')).toBeInTheDocument();
			expect(getStats).toHaveBeenCalledTimes(2);   // 3 evenements -> 1 seul rechargement
			expect(screen.queryByRole('status')).not.toBeInTheDocument();   // pas de « Chargement » en direct
		});

		it("ignore stats:changed d'un autre casino", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			renderPage();
			await screen.findByText('42');

			await emettre(WS_EVENTS.STATS_CHANGED, { casinoId: 'autre-casino' });
			await act(async () => { vi.advanceTimersByTime(2000); });

			expect(getStats).toHaveBeenCalledTimes(1);
		});

		it("a l'ouverture, « rejointe » recharge : un changement arrive entre-temps n'est pas perdu", async () => {
			vi.mocked(getStats)
				.mockResolvedValueOnce(stats)
				.mockResolvedValueOnce({ ...stats, totals: { ...stats.totals, reservations: 43 } });
			renderPage();
			await screen.findByText('42');

			await rejoindreSalle();   // entree dans la salle juste apres le premier chargement

			expect(await screen.findByText('43')).toBeInTheDocument();
			expect(getStats).toHaveBeenCalledTimes(2);
		});

		it('recharge a chaque « rejointe » (apres chaque coupure)', async () => {
			renderPage();
			await screen.findByText('42');

			await rejoindreSalle();
			await rejoindreSalle();

			expect(getStats).toHaveBeenCalledTimes(3);   // ouverture + 2 retours dans la salle
		});

		it("une reponse en retard n'ecrase pas une reponse plus recente", async () => {
			// deux requetes qu'on fait repondre a la main, dans l'ordre qu'on veut
			let repondreAncienne!: (s: CasinoStats) => void;
			let repondreRecente!: (s: CasinoStats) => void;
			vi.mocked(getStats)
				.mockReturnValueOnce(new Promise((ok) => { repondreAncienne = ok; }))
				.mockReturnValueOnce(new Promise((ok) => { repondreRecente = ok; }));
			renderPage();                  // requete 1 (ouverture), encore en route

			await rejoindreSalle();        // requete 2, pendant que la 1 n'a pas repondu

			await act(async () => { repondreRecente({ ...stats, totals: { ...stats.totals, reservations: 43 } }); });
			await act(async () => { repondreAncienne(stats); });   // la 1 arrive en dernier

			expect(screen.getByText('43')).toBeInTheDocument();
			expect(screen.queryByText('42')).not.toBeInTheDocument();
		});
	});
});
