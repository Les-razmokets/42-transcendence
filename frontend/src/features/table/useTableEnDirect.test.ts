import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { WS_EVENTS, type Table } from '@transcendence/shared';
import { socket } from '@/lib/socket';
import { useTableEnDirect } from './useTableEnDirect';

// tout ce que la fausse socket partage avec les tests (vi.hoisted : cree avant les vi.mock)
const { ecouteurs, emitWithAck, etat } = vi.hoisted(() => ({
  ecouteurs: new Map<string, (...args: unknown[]) => void>(),
  emitWithAck: vi.fn(),
  etat: { connecte: true },
}));

// fausse socket : socket.timeout(5000).emitWithAck(...) appelle notre emitWithAck
vi.mock('@/lib/socket', () => ({
  socket: {
    get connected() { return etat.connecte; },
    on: vi.fn((nom: string, f: (...args: unknown[]) => void) => { ecouteurs.set(nom, f); }),
    off: vi.fn((nom: string) => { ecouteurs.delete(nom); }),
    emit: vi.fn(),
    timeout: vi.fn(() => ({ emitWithAck })),
  },
}));

// une table de 3 places : 1 et 3 libres, 2 occupee
function table(partiel: Partial<Table> = {}): Table {
  return {
    id: 't1',
    casinoId: 'casino-1',
    name: 'Table 1',
    variant: 'TEXAS_HOLDEM',
    smallBlind: 1,
    bigBlind: 2,
    maxSeats: 3,
    status: 'OPEN',
    moneyOnTable: 450000,
    seats: [
      { id: 's1', seatNumber: 1, status: 'FREE', reserved: false },
      { id: 's2', seatNumber: 2, status: 'OCCUPIED', reserved: false },
      { id: 's3', seatNumber: 3, status: 'FREE', reserved: false },
    ],
    ...partiel,
  };
}

const initiale = table();

function suivre() {
  return renderHook(() => useTableEnDirect('casino-1', 't1', initiale));
}

describe('useTableEnDirect', () => {
  beforeEach(() => {
    ecouteurs.clear();
    // par defaut, le serveur accepte et renvoie la table demandee
    emitWithAck.mockReset().mockImplementation(async (_evenement: string, { tableId }: { tableId: string }) =>
      ({ ok: true, snapshot: table({ id: tableId }) }));
    vi.mocked(socket.emit).mockClear();
    etat.connecte = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('part de la table du loader, puis prend celle de l ack', async () => {
    emitWithAck.mockResolvedValue({ ok: true, snapshot: table({ status: 'PAUSED' }) });
    const { result } = suivre();

    expect(result.current.table?.status).toBe('OPEN');
    await waitFor(() => expect(result.current.table?.status).toBe('PAUSED'));
    expect(emitWithAck).toHaveBeenCalledWith(WS_EVENTS.TABLE_JOIN, { casinoId: 'casino-1', tableId: 't1' });
  });

  it('table:state de cette table la remplace, celui d une autre est ignore', async () => {
    const { result } = suivre();
    await waitFor(() => expect(emitWithAck).toHaveBeenCalled());

    act(() => ecouteurs.get(WS_EVENTS.TABLE_STATE)?.(table({ id: 't2', status: 'PAUSED' })));
    expect(result.current.table?.status).toBe('OPEN');

    act(() => ecouteurs.get(WS_EVENTS.TABLE_STATE)?.(table({ status: 'PAUSED' })));
    expect(result.current.table?.status).toBe('PAUSED');
  });

  it('table:removed signale la table supprimee', async () => {
    const { result } = suivre();
    await waitFor(() => expect(emitWithAck).toHaveBeenCalled());

    act(() => ecouteurs.get(WS_EVENTS.TABLE_REMOVED)?.({ tableId: 't1' }));

    expect(result.current.supprimee).toBe(true);
  });

  it('join NOT_FOUND : table supprimee, sans nouvel essai', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    emitWithAck.mockResolvedValue({ ok: false, code: 'NOT_FOUND' });
    const { result } = suivre();

    await waitFor(() => expect(result.current.supprimee).toBe(true));
    await act(async () => { vi.advanceTimersByTime(5000); });

    expect(emitWithAck).toHaveBeenCalledTimes(1);
    expect(result.current.erreur).toBeNull();
  });

  it('echec passager : erreur, puis nouvel essai apres 5 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    emitWithAck.mockResolvedValueOnce({ ok: false, code: 'INTERNAL' });
    const { result } = suivre();
    await waitFor(() => expect(result.current.erreur).toBe('INTERNAL'));

    await act(async () => { vi.advanceTimersByTime(5000); });

    await waitFor(() => expect(result.current.erreur).toBeNull());
    expect(emitWithAck).toHaveBeenCalledTimes(2);
  });

  it('TIMEOUT si le serveur ne repond pas', async () => {
    emitWithAck.mockRejectedValue(new Error('operation has timed out'));
    const { result } = suivre();

    await waitFor(() => expect(result.current.erreur).toBe('TIMEOUT'));
  });

  it('affiche la coupure, puis la retire a la reconnexion (avec un nouveau join)', async () => {
    const { result } = suivre();
    await waitFor(() => expect(emitWithAck).toHaveBeenCalledTimes(1));

    etat.connecte = false;
    act(() => ecouteurs.get('disconnect')?.('transport close'));
    expect(result.current.erreur).toBe('DECONNECTE');

    etat.connecte = true;
    await act(async () => { ecouteurs.get('connect')?.(); });

    await waitFor(() => expect(result.current.erreur).toBeNull());
    expect(emitWithAck).toHaveBeenCalledTimes(2);
  });

  it("n'affiche rien quand c'est nous qui fermons (logout)", async () => {
    const { result } = suivre();
    await waitFor(() => expect(emitWithAck).toHaveBeenCalled());

    act(() => ecouteurs.get('disconnect')?.('io client disconnect'));

    expect(result.current.erreur).toBeNull();
  });

  it('reset de 5 h : nouveau join', async () => {
    suivre();
    await waitFor(() => expect(emitWithAck).toHaveBeenCalledTimes(1));

    await act(async () => { ecouteurs.get(WS_EVENTS.CASINO_DAY_RESET)?.(); });

    expect(emitWithAck).toHaveBeenCalledTimes(2);
  });

  it('au demontage : table:leave, plus d ecoute, plus de nouvel essai', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    emitWithAck.mockResolvedValue({ ok: false, code: 'INTERNAL' });
    const { result, unmount } = suivre();
    await waitFor(() => expect(result.current.erreur).toBe('INTERNAL'));

    unmount();
    await act(async () => { vi.advanceTimersByTime(5000); });

    expect(socket.emit).toHaveBeenCalledWith(WS_EVENTS.TABLE_LEAVE, { tableId: 't1' });
    expect(ecouteurs.size).toBe(0);
    expect(emitWithAck).toHaveBeenCalledTimes(1);
  });

  it("changement de table : quitte l'ancienne, suit la nouvelle", async () => {
    const { result, rerender } = renderHook(
      ({ id, init }) => useTableEnDirect('casino-1', id, init),
      { initialProps: { id: 't1', init: initiale } },
    );
    await waitFor(() => expect(emitWithAck).toHaveBeenCalledTimes(1));

    rerender({ id: 't2', init: table({ id: 't2' }) });

    expect(result.current.table?.id).toBe('t2');
    expect(socket.emit).toHaveBeenCalledWith(WS_EVENTS.TABLE_LEAVE, { tableId: 't1' });
    await waitFor(() =>
      expect(emitWithAck).toHaveBeenLastCalledWith(WS_EVENTS.TABLE_JOIN, { casinoId: 'casino-1', tableId: 't2' }));
  });
});
