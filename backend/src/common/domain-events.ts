/**
 * Événements de domaine émis par TablesService / ReservationsService APRÈS le
 * commit, jamais pour une transition refusée. Interne au backend : le listener
 * WebSockets (issue 5) les écoute, relit la table et envoie son état complet.
 */
export const DOMAIN_EVENTS = {
  // Un simple signal : le listener relit la table lui-même.
  TABLE_CHANGED: 'table.changed',
  // Cron de 5 h : une seule fois, sans données ; le front recharge.
  CASINO_DAY_RESET: 'casino.day-reset',
  MEMBERSHIP_CHANGED: 'membership.changed',
  SESSION_ENDED: 'session.ended',
} as const;

export interface TableChangedEvent {
  casinoId: string;
  tableId: string;
}

export interface MembershipChangedEvent {
  casinoId: string;
  userId: string;
}

export interface SessionEndedEvent {
  userId: string;
  sessionId: string;
}