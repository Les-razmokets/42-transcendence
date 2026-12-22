import type { Language } from '@transcendence/shared';

/**
 * Événements de domaine émis APRÈS l'écriture en base, jamais pour une action
 * refusée. Internes au backend : le listener WebSockets (websockets.listener.ts)
 * les écoute. Ce sont des SIGNAUX (des ids, pas de valeurs) : le listener relit
 * lui-même la base avant d'envoyer quoi que ce soit.
 *  - TablesService / ReservationsService : table.changed, casino.day-reset (issue 5) ;
 *  - CasinosMembersService : membership.changed (issue 7) ;
 *  - AdminUsersService.update : user.role-changed ;
 *  - AuthController (logout) : session.ended (issue 7) ;
 *  - UsersService.deleteAccount : user.deleted (RGPD), écouté aussi par
 *    PaymentsListener (remboursements / intents, après le commit).
 *  - UsersService (export, updateMe) : user.exported, user.updated (RGPD) ;
 *  - AdminUsersService.update : user.updated-by-admin.
 * Les événements RGPD (user.deleted, user.exported, user.updated,
 * user.updated-by-admin) sont aussi écoutés par MailListener : email de
 * confirmation à l'utilisateur. Ils portent donc l'adresse, lue au moment de l'action.
 */
export const DOMAIN_EVENTS = {
  // Un simple signal : le listener relit la table lui-même.
  TABLE_CHANGED: 'table.changed',
  // Cron de 5 h : une seule fois, sans données ; le front recharge.
  CASINO_DAY_RESET: 'casino.day-reset',
  // Ajout, changement de rôle ou retrait d'un membre : le listener revérifie
  // l'accès de CET utilisateur à la room staff de CE casino, depuis la base.
  MEMBERSHIP_CHANGED: 'membership.changed',
  // Changement du rôle global (USER / ADMIN) par un admin : le listener revérifie
  // l'accès de CET utilisateur à chaque room staff où il se trouve.
  USER_ROLE_CHANGED: 'user.role-changed',
  // Logout : le listener déconnecte les sockets de CETTE session (jti) de cet
  // utilisateur, pas ses autres appareils.
  SESSION_ENDED: 'session.ended',
  // Suppression de compte : déconnecte TOUS les sockets de l'utilisateur, et
  // rembourse / annule les paiements des réservations touchées.
  USER_DELETED: 'user.deleted',
  // Export / modification du profil (RGPD) : email de confirmation à l'utilisateur.
  USER_EXPORTED: 'user.exported',
  USER_UPDATED: 'user.updated',
  // Modification d'un compte par un admin : email à l'utilisateur, toujours en
  // anglais (la requête vient de l'admin, sa langue n'est pas celle de l'utilisateur).
  USER_UPDATED_BY_ADMIN: 'user.updated-by-admin',
  RESERVATIONS_CHANGED: 'reservations.changed',
} as const;

export interface TableChangedEvent {
  casinoId: string;
  tableId: string;
}

export interface MembershipChangedEvent {
  casinoId: string;
  userId: string;
}

export interface UserRoleChangedEvent {
  userId: string;
}

export interface SessionEndedEvent {
  userId: string;
  // le jti du JWT de la session qui se termine
  sessionId: string;
}

export interface UserDeletedEvent {
  userId: string;
  // réservations CONFIRMED annulées par la suppression : à rembourser
  cancelledIds: string[];
  // réservations PENDING_PAYMENT expirées : intents Stripe à annuler
  expiredIds: string[];
  // adresse lue AVANT l'anonymisation : après le commit, la base n'a plus que
  // deleted-<id>@example.invalid. Sert à l'email de confirmation.
  email: string;
  // moment de la suppression (affiché dans l'email)
  at: Date;
  // langue du site de l'utilisateur, lue dans l'en-tête Accept-Language de sa
  // requête (RequestLanguage) : l'email part dans cette langue
  language: Language;
}

export interface UserUpdatedEvent {
  userId: string;
  email: string;
  // NOMS des champs modifiés (clés du PATCH), jamais leurs valeurs
  fields: string[];
  at: Date;
  // langue du site de l'utilisateur, lue dans l'en-tête Accept-Language de sa
  // requête (RequestLanguage) : l'email part dans cette langue
  language: Language;
}

export interface UserExportedEvent {
  userId: string;
  email: string;
  at: Date;
  // langue du site de l'utilisateur, lue dans l'en-tête Accept-Language de sa
  // requête (RequestLanguage) : l'email part dans cette langue
  language: Language;
}

export interface ReservationsChangedEvent {
  reservationIds: string[];
}

// Pas de langue : l'email part toujours en anglais (voir USER_UPDATED_BY_ADMIN).
export interface UserUpdatedByAdminEvent {
  userId: string;
  email: string;
  // NOMS des champs modifiés par l'admin (rôle compris), jamais leurs valeurs
  fields: string[];
  // moment de la modification (affiché dans l'email)
  at: Date;
}
