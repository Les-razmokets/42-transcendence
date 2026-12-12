import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { WS_EVENTS } from '@transcendence/shared';
import { socket } from '@/lib/socket';
import { useStaffRoom, roomStaff } from './useStaffRoom';

// tout ce que les mocks partagent avec les tests (vi.hoisted : cree avant les vi.mock)
const { ecouteurs, emitWithAck, connect, etat } = vi.hoisted(() => ({
  ecouteurs: new Map<string, (...args: unknown[]) => void>(),
  emitWithAck: vi.fn(),
  connect: vi.fn(),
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

// fausse session : connect = recharger la session
vi.mock('@/lib/session/contexte', () => ({
  useSession: () => ({ user: null, load: false, connect, disconnect: vi.fn() }),
}));

describe('useStaffRoom', () => {
  beforeEach(() => {
    ecouteurs.clear();
    emitWithAck.mockReset().mockResolvedValue({ ok: true });
    connect.mockReset().mockResolvedValue(undefined);
    vi.mocked(socket.emit).mockClear();
    etat.connecte = true;
  });

  afterEach(() => {
    vi.useRealTimers();
});

  it('rejoint la room staff si la socket est deja connectee', async () => {
    const { result } = renderHook(() => useStaffRoom('casino-1', true));

    await waitFor(() =>
      expect(emitWithAck).toHaveBeenCalledWith(WS_EVENTS.STAFF_JOIN, { casinoId: 'casino-1' }));
    expect(result.current).toBeNull();
  });

  it('attend la connexion, puis rejoint a chaque connect', async () => {
    etat.connecte = false;
    renderHook(() => useStaffRoom('casino-1', true));
    expect(emitWithAck).not.toHaveBeenCalled();

    // la socket se connecte : comme en vrai, connected passe a true avant l'evenement
    etat.connecte = true;
    await act(async () => { ecouteurs.get('connect')?.(); });
    expect(emitWithAck).toHaveBeenCalledTimes(1);

    // reconnexion : les rooms sont perdues, on rejoint a nouveau
    await act(async () => { ecouteurs.get('connect')?.(); });
    expect(emitWithAck).toHaveBeenCalledTimes(2);
  });

  it("ne fait rien si l'acces est refuse par la session", () => {
    renderHook(() => useStaffRoom('casino-1', false));

    expect(emitWithAck).not.toHaveBeenCalled();
    expect(ecouteurs.size).toBe(0);
  });

  it('NOT_FOUND : erreur et rechargement de la session', async () => {
    emitWithAck.mockResolvedValue({ ok: false, code: 'NOT_FOUND' });
    const { result } = renderHook(() => useStaffRoom('casino-1', true));

    await waitFor(() => expect(result.current).toBe('NOT_FOUND'));
    expect(connect).toHaveBeenCalled();
  });

  it('autre refus : erreur, sans recharger la session', async () => {
    emitWithAck.mockResolvedValue({ ok: false, code: 'RATE_LIMITED' });
    const { result } = renderHook(() => useStaffRoom('casino-1', true));

    await waitFor(() => expect(result.current).toBe('RATE_LIMITED'));
    expect(connect).not.toHaveBeenCalled();
  });

  it('TIMEOUT si le serveur ne repond pas', async () => {
    emitWithAck.mockRejectedValue(new Error('operation has timed out'));
    const { result } = renderHook(() => useStaffRoom('casino-1', true));

    await waitFor(() => expect(result.current).toBe('TIMEOUT'));
  });

  it('staff:revoked pour ce casino : erreur et rechargement de la session', async () => {
    const { result } = renderHook(() => useStaffRoom('casino-1', true));
    await waitFor(() => expect(emitWithAck).toHaveBeenCalled());

    act(() => ecouteurs.get(WS_EVENTS.STAFF_REVOKED)?.({ casinoId: 'casino-1' }));

    expect(result.current).toBe('NOT_FOUND');
    expect(connect).toHaveBeenCalled();
  });

  it("staff:revoked pour un autre casino : ignore", async () => {
    const { result } = renderHook(() => useStaffRoom('casino-1', true));
    await waitFor(() => expect(emitWithAck).toHaveBeenCalled());

    act(() => ecouteurs.get(WS_EVENTS.STAFF_REVOKED)?.({ casinoId: 'casino-2' }));

    expect(result.current).toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });

  it('quitte la room et retire ses ecoutes au demontage', async () => {
    const { unmount } = renderHook(() => useStaffRoom('casino-1', true));
    await waitFor(() => expect(emitWithAck).toHaveBeenCalled());

    unmount();

    expect(socket.emit).toHaveBeenCalledWith(WS_EVENTS.STAFF_LEAVE, { casinoId: 'casino-1' });
    expect(ecouteurs.size).toBe(0);
  });

  it("changement de casino : quitte l'ancien, rejoint le nouveau", async () => {
    const { rerender } = renderHook(({ id }) => useStaffRoom(id, true), {
      initialProps: { id: 'casino-1' },
    });
    await waitFor(() => expect(emitWithAck).toHaveBeenCalledTimes(1));

    rerender({ id: 'casino-2' });

    expect(socket.emit).toHaveBeenCalledWith(WS_EVENTS.STAFF_LEAVE, { casinoId: 'casino-1' });
    await waitFor(() =>
      expect(emitWithAck).toHaveBeenLastCalledWith(WS_EVENTS.STAFF_JOIN, { casinoId: 'casino-2' }));
  });

  it('affiche la coupure, puis la retire a la reconnexion', async () => {
    const { result } = renderHook(() => useStaffRoom('casino-1', true));
    await waitFor(() => expect(emitWithAck).toHaveBeenCalledTimes(1));

    etat.connecte = false;
    act(() => ecouteurs.get('disconnect')?.('transport close'));
    expect(result.current).toBe('DECONNECTE');

    etat.connecte = true;
    await act(async () => { ecouteurs.get('connect')?.(); });
    await waitFor(() => expect(result.current).toBeNull());
  });

  it("n'affiche rien quand c'est nous qui fermons (logout)", async () => {
    const { result } = renderHook(() => useStaffRoom('casino-1', true));
    await waitFor(() => expect(emitWithAck).toHaveBeenCalled());

    act(() => ecouteurs.get('disconnect')?.('io client disconnect'));

    expect(result.current).toBeNull();
  });

  it('reessaie le join apres un echec passager', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    emitWithAck
      .mockResolvedValueOnce({ ok: false, code: 'INTERNAL' })
      .mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useStaffRoom('casino-1', true));
    await waitFor(() => expect(result.current).toBe('INTERNAL'));

    await act(async () => { vi.advanceTimersByTime(5000); });

    await waitFor(() => expect(result.current).toBeNull());
    expect(emitWithAck).toHaveBeenCalledTimes(2);
  });

  it('ne reessaie pas un join INVALID (bug du front)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    emitWithAck.mockResolvedValue({ ok: false, code: 'INVALID' });
    const { result } = renderHook(() => useStaffRoom('casino-1', true));
    await waitFor(() => expect(result.current).toBe('INVALID'));

    await act(async () => { vi.advanceTimersByTime(5000); });

    expect(emitWithAck).toHaveBeenCalledTimes(1);
  });

  it("n'essaie plus de rejoindre apres le demontage", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    emitWithAck.mockResolvedValue({ ok: false, code: 'INTERNAL' });
    const { result, unmount } = renderHook(() => useStaffRoom('casino-1', true));
    await waitFor(() => expect(result.current).toBe('INTERNAL'));

    unmount();
    await act(async () => { vi.advanceTimersByTime(5000); });

    expect(emitWithAck).toHaveBeenCalledTimes(1);
  });


  it('previent les pages quand la room est rejointe', async () => {
    const rejointe = vi.fn();
    roomStaff.addEventListener('rejointe', rejointe);

    renderHook(() => useStaffRoom('casino-1', true));

    await waitFor(() => expect(rejointe).toHaveBeenCalledTimes(1));
    roomStaff.removeEventListener('rejointe', rejointe);
  });

  it('ne previent pas les pages si le join echoue', async () => {
    emitWithAck.mockResolvedValue({ ok: false, code: 'NOT_FOUND' });
    const rejointe = vi.fn();
    roomStaff.addEventListener('rejointe', rejointe);

    const { result } = renderHook(() => useStaffRoom('casino-1', true));

    await waitFor(() => expect(result.current).toBe('NOT_FOUND'));
    expect(rejointe).not.toHaveBeenCalled();
    roomStaff.removeEventListener('rejointe', rejointe);
  });
});
