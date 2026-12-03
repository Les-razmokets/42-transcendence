/**
 * Événements de domaine émis APRÈS l'écriture en base, jamais pour une action
 * refusée. Internes au backend : le listener WebSockets (websockets.listener.ts)
 * les écoute. Ce sont des SIGNAUX (des ids, pas de valeurs) : le listener relit
 * lui-même la base avant d'envoyer quoi que ce soit.
 *  - TablesService / ReservationsService : table.changed, casino.day-reset (issue 5) ;
 *  - CasinosMembersService : membership.changed (issue 7) ;
 *  - AuthController (logout) : session.ended (issue 7).
 */
export const DOMAIN_EVENTS = {
  // Un simple signal : le listener relit la table lui-même.
  TABLE_CHANGED: 'table.changed',
  // Cron de 5 h : une seule fois, sans données ; le front recharge.
  CASINO_DAY_RESET: 'casino.day-reset',
  // Ajout, changement de rôle ou retrait d'un membre : le listener revérifie
  // l'accès de CET utilisateur à la room staff de CE casino, depuis la base.
  MEMBERSHIP_CHANGED: 'membership.changed',
  // Logout : le listener déconnecte les sockets de CETTE session (jti) de cet
  // utilisateur, pas ses autres appareils.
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
  // le jti du JWT de la session qui se termine
  sessionId: string;
}
