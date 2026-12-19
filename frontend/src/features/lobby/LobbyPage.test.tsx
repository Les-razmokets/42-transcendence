import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { WS_EVENTS, type PublicCasino, type Table } from '@transcendence/shared';
import '@/lib/i18n';
import { casino, tables } from '@/lib/mocks/lobby';
import { LobbyPage } from './LobbyPage';
import { getCasinos, getTables } from './api';

// On remplace les appels réseau : chaque test choisit ce que « renvoie le back »
vi.mock('./api', () => ({ getTables: vi.fn(), getCasinos: vi.fn() }));


// fausse socket : on retient les fonctions posees avec on(), pour pouvoir les declencher
const ecouteurs = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>());
vi.mock('@/lib/socket', () => ({
  socket: {
    on: vi.fn((nom: string, f: (...args: unknown[]) => void) => { ecouteurs.set(nom, f); }),
    off: vi.fn((nom: string) => { ecouteurs.delete(nom); }),
  },
}));

// <CarteTable> contient des <Link> : il faut un routeur
function renderLobby() {
  return render(
    <MemoryRouter>
      <LobbyPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(getTables).mockReset();
  vi.mocked(getCasinos).mockReset();
});

describe('LobbyPage', () => {
  it('n’affiche rien pendant le chargement', () => {
    // Promesses qui ne se résolvent jamais : on reste en chargement
    vi.mocked(getTables).mockReturnValue(new Promise(() => {}));
    vi.mocked(getCasinos).mockReturnValue(new Promise(() => {}));

    const { container } = renderLobby();

    expect(container).toBeEmptyDOMElement();
  });

  it('affiche une carte par table ouverte, avec le nom du casino et les détails', async () => {
    vi.mocked(getTables).mockResolvedValue(tables);
    vi.mocked(getCasinos).mockResolvedValue([casino]);

    renderLobby();

    // Le mock contient 4 tables dont 1 PAUSED : il doit en rester 3
    const cartes = await screen.findAllByRole('listitem');
    expect(cartes).toHaveLength(3);
    expect(getTables).toHaveBeenCalledWith(casino.id);
    expect(screen.getAllByText('Casino du lac')).toHaveLength(3);
    expect(within(cartes[0]).getByText("NLH 1/2 · 3 libres · 4'500 CHF en jeu")).toBeInTheDocument();
  });

  it('cache les tables en pause (status PAUSED)', async () => {
    vi.mocked(getTables).mockResolvedValue(tables);
    vi.mocked(getCasinos).mockResolvedValue([casino]);

    renderLobby();

    await screen.findAllByRole('listitem');
    // table-3 (PAUSED) est la seule à 1/2 avec 9 places libres
    expect(screen.queryByText(/9 libres/)).toBeNull();
  });

  it('les cartes des tables avec des places libres mènent à /casinos/:casinoId/tables/:id', async () => {
    vi.mocked(getTables).mockResolvedValue(tables);
    vi.mocked(getCasinos).mockResolvedValue([casino]);

    renderLobby();

    const liens = await screen.findAllByRole('link');
    expect(liens.map((l) => l.getAttribute('href'))).toEqual([
      '/casinos/casino-1/tables/table-1',
      '/casinos/casino-1/tables/table-4',
    ]);
  });

  it('une table complète n’est pas cliquable', async () => {
    vi.mocked(getTables).mockResolvedValue(tables);
    vi.mocked(getCasinos).mockResolvedValue([casino]);

    renderLobby();

    const complete = await screen.findByText(/Complète/);
    expect(complete.closest('a')).toBeNull();
  });

  it('affiche un message si aucune table n’est ouverte', async () => {
    vi.mocked(getTables).mockResolvedValue([tables[2]]); // seulement la table PAUSED
    vi.mocked(getCasinos).mockResolvedValue([casino]);

    renderLobby();

    expect(await screen.findByText('Aucune table ouverte pour le moment.')).toBeInTheDocument();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('affiche une erreur si le chargement échoue', async () => {
    vi.mocked(getTables).mockRejectedValue(new Error('réseau'));
    vi.mocked(getCasinos).mockResolvedValue([casino]);

    renderLobby();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Impossible de charger les tables, réessaie plus tard.',
    );
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('recharge le lobby au reset de 5 h', async () => {
    vi.mocked(getTables).mockResolvedValue(tables);
    vi.mocked(getCasinos).mockResolvedValue([casino]);
    renderLobby();
    await waitFor(() => expect(getCasinos).toHaveBeenCalledTimes(1));

    await act(async () => { ecouteurs.get(WS_EVENTS.CASINO_DAY_RESET)?.(); });

    await waitFor(() => expect(getCasinos).toHaveBeenCalledTimes(2));
  });
});

// ===================================================================== TSK-101
// Lobby en direct : le back envoie `lobby:table` (la table complète, quel que soit
// son statut) à chaque changement, et `lobby:table-removed { tableId }` à chaque
// suppression. Le lobby n'affiche que les tables OPEN, rangées par nom de casino
// puis par nom de table (le même ordre que le chargement HTTP).
//
// Les cartes n'affichent pas le nom de la table : on les reconnaît à leurs
// détails (variante + blinds), différents pour chaque table du test.
describe('LobbyPage en direct (TSK-101)', () => {
  // table-1 « NLH 1/2 · 3 libres », table-2 « NLH 2/5 · Complète », table-4 « PLO 1/2 · 2 libres »
  const azur: PublicCasino = { id: 'casino-azur', name: 'Azur', city: 'Genève', address: 'Rue 1' };
  const nouveauCasino: PublicCasino = { id: 'casino-neuf', name: 'Casino neuf', city: 'Sion', address: 'Rue 2' };

  function nouvelleTable(modifs: Partial<Table> = {}): Table {
    return {
      ...tables[0],
      id: 'table-neuve',
      name: 'Table neuve',
      smallBlind: 50,
      bigBlind: 100,
      ...modifs,
    };
  }

  // Le texte de chaque carte, dans l'ordre d'affichage
  const cartes = () => screen.queryAllByRole('listitem').map((li) => li.textContent ?? '');

  async function envoyer(evenement: string, payload?: unknown) {
    await act(async () => { ecouteurs.get(evenement)?.(payload); });
  }

  async function lobbyCharge(liste: Table[] = tables, casinos: PublicCasino[] = [casino]) {
    vi.mocked(getCasinos).mockResolvedValue(casinos);
    vi.mocked(getTables).mockImplementation(async (id: string) => liste.filter((t) => t.casinoId === id));
    const vue = renderLobby();
    await screen.findAllByRole('listitem');
    return vue;
  }

  describe('lobby:table, table OPEN déjà affichée', () => {
    it('remplace la carte : une place réservée en plus = une place libre en moins', async () => {
      await lobbyCharge();
      const t1 = tables[0];
      await envoyer(WS_EVENTS.LOBBY_TABLE, {
        ...t1,
        seats: t1.seats.map((s) => (s.seatNumber === 2 ? { ...s, reserved: true } : s)),
      });

      expect(cartes()).toHaveLength(3);
      expect(cartes()[0]).toMatch(/NLH 1\/2 · 2 libres/);
    });

    it('le floor libère une place : le compte remonte', async () => {
      await lobbyCharge();
      const t2 = tables[1];
      await envoyer(WS_EVENTS.LOBBY_TABLE, {
        ...t2,
        seats: t2.seats.map((s) => (s.seatNumber === 1 ? { ...s, status: 'FREE' } : s)),
      });

      expect(cartes()[1]).toMatch(/NLH 2\/5 · 1 libre/);
    });

    it('dernières places réservées : la carte devient « Complète » et n’est plus cliquable', async () => {
      await lobbyCharge();
      const t4 = tables[3];
      await envoyer(WS_EVENTS.LOBBY_TABLE, {
        ...t4,
        seats: t4.seats.map((s) => ({ ...s, reserved: s.status === 'FREE' })),
      });

      expect(cartes()[2]).toMatch(/PLO 1\/2 · Complète/);
      const liens = screen.getAllByRole('link').map((l) => l.getAttribute('href'));
      expect(liens).not.toContain('/casinos/casino-1/tables/table-4');
    });

    it('la carte garde sa place (pas de saut en fin de liste)', async () => {
      await lobbyCharge();
      await envoyer(WS_EVENTS.LOBBY_TABLE, { ...tables[0], moneyOnTable: 0 });

      expect(cartes()[0]).toMatch(/NLH 1\/2/);
      expect(cartes()[1]).toMatch(/NLH 2\/5/);
      expect(cartes()[2]).toMatch(/PLO 1\/2/);
    });

    it('casino connu : pas de rechargement HTTP', async () => {
      await lobbyCharge();
      await envoyer(WS_EVENTS.LOBBY_TABLE, { ...tables[0], moneyOnTable: 0 });

      expect(getCasinos).toHaveBeenCalledTimes(1);
      expect(getTables).toHaveBeenCalledTimes(1);
    });
  });

  describe('lobby:table, nouvelle table OPEN', () => {
    it('ajoute une carte, avec le nom du casino, sans recharger', async () => {
      await lobbyCharge();
      await envoyer(WS_EVENTS.LOBBY_TABLE, nouvelleTable());

      expect(cartes()).toHaveLength(4);
      const carte = cartes().find((c) => /NLH 50\/100/.test(c));
      expect(carte).toContain('Casino du lac');
      expect(getCasinos).toHaveBeenCalledTimes(1);
    });

    it('la range à sa place : par nom de table dans son casino', async () => {
      await lobbyCharge();
      // « Table 3 » se range entre « Table 2 » et « Table 4 »
      await envoyer(WS_EVENTS.LOBBY_TABLE, nouvelleTable({ name: 'Table 3' }));

      expect(cartes()[2]).toMatch(/NLH 50\/100/);
      expect(cartes()[3]).toMatch(/PLO 1\/2/);
    });

    it('la range à sa place : par nom de casino d’abord', async () => {
      const tableAzur = nouvelleTable({ id: 'table-azur', casinoId: azur.id, name: 'Zèbre', smallBlind: 10, bigBlind: 20 });
      await lobbyCharge([...tables, tableAzur], [azur, casino]);
      // « Azur » passe avant « Casino du lac », même si la table s'appelle « Alpha »
      await envoyer(WS_EVENTS.LOBBY_TABLE, nouvelleTable({ casinoId: azur.id, name: 'Alpha' }));

      expect(cartes()[0]).toMatch(/NLH 50\/100/);
      expect(cartes()[0]).toContain('Azur');
      expect(cartes()[1]).toMatch(/NLH 10\/20/);
      expect(cartes()[2]).toMatch(/NLH 1\/2/);
    });

    it('une table rouverte (PAUSED → OPEN) réapparaît', async () => {
      await lobbyCharge();
      expect(screen.queryByText(/9 libres/)).toBeNull();
      await envoyer(WS_EVENTS.LOBBY_TABLE, { ...tables[2], status: 'OPEN' });

      expect(cartes()).toHaveLength(4);
      expect(screen.getByText(/9 libres/)).toBeInTheDocument();
    });

    it('le lobby était vide : la première table ouverte s’affiche', async () => {
      vi.mocked(getCasinos).mockResolvedValue([casino]);
      vi.mocked(getTables).mockResolvedValue([tables[2]]); // seulement la table PAUSED
      renderLobby();
      await screen.findByText('Aucune table ouverte pour le moment.');

      await envoyer(WS_EVENTS.LOBBY_TABLE, nouvelleTable());

      expect(cartes()).toHaveLength(1);
      expect(screen.queryByText('Aucune table ouverte pour le moment.')).toBeNull();
    });
  });

  describe('lobby:table, casino inconnu', () => {
    it('recharge le lobby, puis affiche la carte avec le nom du nouveau casino', async () => {
      await lobbyCharge();
      const tableNeuve = nouvelleTable({ casinoId: nouveauCasino.id });
      vi.mocked(getCasinos).mockResolvedValue([casino, nouveauCasino]);
      vi.mocked(getTables).mockImplementation(async (id: string) =>
        [...tables, tableNeuve].filter((t) => t.casinoId === id));

      await envoyer(WS_EVENTS.LOBBY_TABLE, tableNeuve);

      await waitFor(() => expect(getCasinos).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(cartes()).toHaveLength(4));
      expect(cartes().find((c) => /NLH 50\/100/.test(c))).toContain('Casino neuf');
    });

    it('une table PAUSED d’un casino inconnu : rien à afficher, pas de rechargement', async () => {
      await lobbyCharge();
      await envoyer(WS_EVENTS.LOBBY_TABLE, nouvelleTable({ casinoId: nouveauCasino.id, status: 'PAUSED' }));

      expect(getCasinos).toHaveBeenCalledTimes(1);
      expect(cartes()).toHaveLength(3);
    });
  });

  describe('lobby:table, table plus OPEN', () => {
    it('le floor met la table en pause : la carte disparaît', async () => {
      await lobbyCharge();
      await envoyer(WS_EVENTS.LOBBY_TABLE, { ...tables[0], status: 'PAUSED' });

      expect(cartes()).toHaveLength(2);
      expect(cartes().some((c) => /NLH 1\/2/.test(c))).toBe(false);
    });

    it('une table PAUSED qui n’était pas affichée : rien ne change', async () => {
      await lobbyCharge();
      await envoyer(WS_EVENTS.LOBBY_TABLE, { ...tables[2], moneyOnTable: 100 });

      expect(cartes()).toHaveLength(3);
    });

    it('la dernière table passe en pause : message « aucune table »', async () => {
      await lobbyCharge([tables[0]]);
      await envoyer(WS_EVENTS.LOBBY_TABLE, { ...tables[0], status: 'PAUSED' });

      expect(screen.getByText('Aucune table ouverte pour le moment.')).toBeInTheDocument();
    });
  });

  describe('lobby:table-removed', () => {
    it('retire la carte de la table supprimée', async () => {
      await lobbyCharge();
      await envoyer(WS_EVENTS.LOBBY_TABLE_REMOVED, { tableId: 'table-2' });

      expect(cartes()).toHaveLength(2);
      expect(cartes().some((c) => /NLH 2\/5/.test(c))).toBe(false);
    });

    it('une table qui n’était pas affichée : rien ne change, pas de rechargement', async () => {
      await lobbyCharge();
      await envoyer(WS_EVENTS.LOBBY_TABLE_REMOVED, { tableId: 'table-3' });

      expect(cartes()).toHaveLength(3);
      expect(getCasinos).toHaveBeenCalledTimes(1);
    });
  });

  describe('reconnexion et démontage', () => {
    it('à chaque connect, recharge le lobby (rattrape les événements manqués)', async () => {
      await lobbyCharge();
      const t1Changee = { ...tables[0], status: 'PAUSED' as const };
      vi.mocked(getTables).mockResolvedValue([t1Changee, tables[1], tables[3]]);

      await envoyer('connect');

      await waitFor(() => expect(getCasinos).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(cartes()).toHaveLength(2));
    });

    it('un chargement raté puis un connect réussi : l’erreur disparaît et les tables s’affichent', async () => {
      vi.mocked(getCasinos).mockRejectedValue(new Error('réseau'));
      vi.mocked(getTables).mockResolvedValue(tables);
      renderLobby();
      expect(await screen.findByRole('alert')).toBeInTheDocument();

      vi.mocked(getCasinos).mockResolvedValue([casino]);
      await envoyer('connect');

      await waitFor(() => expect(cartes()).toHaveLength(3));
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('un rechargement raté après un premier succès affiche l’erreur, le suivant réussi la retire', async () => {
      await lobbyCharge();

      vi.mocked(getCasinos).mockRejectedValue(new Error('réseau'));
      await envoyer('connect');
      expect(await screen.findByRole('alert')).toBeInTheDocument();

      vi.mocked(getCasinos).mockResolvedValue([casino]);
      await envoyer(WS_EVENTS.CASINO_DAY_RESET);

      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      expect(cartes()).toHaveLength(3);
    });

    it('au démontage, retire tous ses écouteurs', async () => {
      const vue = await lobbyCharge();
      vue.unmount();

      for (const nom of [
        WS_EVENTS.LOBBY_TABLE,
        WS_EVENTS.LOBBY_TABLE_REMOVED,
        WS_EVENTS.CASINO_DAY_RESET,
        'connect',
      ]) {
        expect(ecouteurs.has(nom)).toBe(false);
      }
    });
  });
});
