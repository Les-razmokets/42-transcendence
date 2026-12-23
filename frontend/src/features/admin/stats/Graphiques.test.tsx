import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@/lib/i18n';
import type { CasinoStats } from '@transcendence/shared';
import { Graphiques, type Mesure } from './Graphiques';

const base: CasinoStats = {
	totals: { reservations: 0, collected: 0, refunded: 0, net: 0, noShowRate: 0 },
	byDay: [],
	byTable: [],
	byStatus: [],
};

// deux jours et deux tables, ou l'ordre change selon la mesure :
// le 19 rapporte plus, le 20 a plus de reservations ; la table centrale rapporte plus, celle du fond a plus de joueurs
const donnees: CasinoStats = {
	...base,
	byDay: [
		{ day: '2026-12-19', reservations: 1, collected: 60000, refunded: 0 },
		{ day: '2026-12-20', reservations: 4, collected: 30000, refunded: 0 },
	],
	byTable: [
		{ tableId: 'table-2', name: 'Table du fond', reservations: 30, net: 210000 },
		{ tableId: 'table-1', name: 'Table centrale', reservations: 12, net: 600000 },
	],
};

// joue le role de la page : garde la mesure, comme CasinoStatsPage
function AvecMesure({ stats }: { stats: CasinoStats }) {
	const [mesure, setMesure] = useState<Mesure>('montant');
	return <Graphiques stats={stats} mesure={mesure} onChangerMesure={setMesure} />;
}

function hauteurs() {
	const jours = within(screen.getByRole('list', { name: /par jour/ })).getAllByRole('listitem');
	return jours.map((j) => (j.firstElementChild as HTMLElement).style.height);
}

function ordreTables() {
	const lignes = within(screen.getByRole('list', { name: 'Par table' })).getAllByRole('listitem');
	return lignes.map((l) => l.querySelector('.typo-texte-fort')?.textContent);
}

describe('Graphiques', () => {
	it('en « Montants », les barres mesurent l argent', () => {
		render(<Graphiques stats={donnees} mesure="montant" onChangerMesure={vi.fn()} />);

		expect(screen.getByRole('heading', { name: 'Encaissé par jour' })).toBeInTheDocument();
		expect(hauteurs()).toEqual(['100%', '50%']);
		expect(ordreTables()).toEqual(['Table centrale', 'Table du fond']);   // la plus rentable en premier
	});

	it('en « Réservations », les barres et l ordre des tables changent', () => {
		render(<Graphiques stats={donnees} mesure="reservations" onChangerMesure={vi.fn()} />);

		expect(screen.getByRole('heading', { name: 'Réservations par jour' })).toBeInTheDocument();
		expect(hauteurs()).toEqual(['25%', '100%']);
		expect(ordreTables()).toEqual(['Table du fond', 'Table centrale']);   // la plus frequentee en premier
	});

	it('cliquer sur une mesure previent la page', async () => {
		const onChangerMesure = vi.fn();
		render(<Graphiques stats={donnees} mesure="montant" onChangerMesure={onChangerMesure} />);

		await userEvent.click(screen.getByRole('radio', { name: 'Réservations' }));

		expect(onChangerMesure).toHaveBeenCalledWith('reservations');
	});

	it('avec la page qui garde la mesure, le clic change bien les graphiques', async () => {
		render(<AvecMesure stats={donnees} />);

		await userEvent.click(screen.getByRole('radio', { name: 'Réservations' }));

		expect(screen.getByRole('radio', { name: 'Réservations' })).toBeChecked();
		expect(hauteurs()).toEqual(['25%', '100%']);
	});

	it('detail de chaque jour au survol, avec le bon pluriel', () => {
		render(<Graphiques stats={donnees} mesure="montant" onChangerMesure={vi.fn()} />);

		const [premier, second] = within(screen.getByRole('list', { name: /par jour/ })).getAllByRole('listitem');
		expect(premier.getAttribute('title')).toMatch(/1 réservation$/);
		expect(second.getAttribute('title')).toMatch(/4 réservations$/);
	});

	it("une periode d'un seul jour n'affiche qu'une date sous le graphique", () => {
		render(<Graphiques
			stats={{ ...base, byDay: [{ day: '2026-12-22', reservations: 1, collected: 1000, refunded: 0 }] }}
			mesure="montant"
			onChangerMesure={vi.fn()}
		/>);

		expect(screen.getAllByText(/22\D12\D2026/)).toHaveLength(1);
	});

	it('sans donnees : un message dans chaque graphique', () => {
		render(<Graphiques stats={base} mesure="montant" onChangerMesure={vi.fn()} />);

		expect(screen.getAllByText('Aucune donnée sur cette période.')).toHaveLength(2);
		expect(screen.queryByRole('list')).not.toBeInTheDocument();
	});
});
