# Schéma de la base de données

Source de vérité : `backend/prisma/schema.prisma`. Ce diagramme doit rester synchronisé avec lui.

Légende des relations :
`||--o{` = un à plusieurs (0 ou plus) · `||--||` = un à un · `PK` = clé primaire · `FK` = clé étrangère · `UK` = unique

```mermaid
erDiagram
    User ||--o{ Membership : "est membre via"
    Casino ||--o{ Membership : "a pour personnel"
    User ||--o{ OAuthAccount : "se connecte via"
    Casino ||--o{ PokerTable : "possède"
    PokerTable ||--|{ Seat : "a des places"
    User ||--o{ Reservation : "réserve"
    Seat ||--o{ Reservation : "historique"
    Reservation ||--o| Payment : "prépaiement (optionnel)"
    User ||--o{ Notification : "reçoit"
    Reservation |o--o{ Notification : "concerne"

    User {
        string id PK "uuid"
        string email UK
        string pseudo UK "pseudo affiché, stocké en minuscules"
        string passwordHash "nullable (comptes OAuth)"
        string firstName
        string lastName
        datetime birthDate
        string phone "nullable"
        Role role "USER | ADMIN"
        datetime createdAt
        datetime updatedAt
        datetime deletedAt "nullable (RGPD : compte anonymisé)"
    }

    Casino {
        string id PK "uuid"
        string name
        string city
        string address
        datetime createdAt
        datetime updatedAt
        datetime deletedAt "nullable (soft delete)"
    }

    Membership {
        string id PK "uuid"
        string userId FK "onDelete Cascade"
        string casinoId FK "onDelete Restrict"
        CasinoRole role "OWNER | FLOOR"
        datetime createdAt
    }

    OAuthAccount {
        string id PK "uuid"
        string userId FK "onDelete Cascade"
        OAuthProvider provider "FORTY_TWO | GITHUB | GOOGLE"
        string providerAccountId "id chez le provider, jamais l'email"
        datetime createdAt
    }

    PokerTable {
        string id PK "uuid"
        string casinoId FK "onDelete Restrict"
        string name "ex : Table 3"
        PokerVariant variant "TEXAS_HOLDEM | OMAHA"
        int smallBlind "centimes (100 = 1 CHF)"
        int bigBlind "centimes"
        int maxSeats "2-10 Hold'em, 2-8 Omaha"
        TableStatus status "OPEN | PAUSED"
        int moneyOnTable "centimes, total saisi par le floor"
        datetime moneyUpdatedAt "nullable, date de la dernière saisie"
        datetime createdAt
        datetime updatedAt
        datetime deletedAt "nullable (soft delete)"
    }

    Seat {
        string id PK "uuid"
        string tableId FK "onDelete Restrict"
        int seatNumber "1 à maxSeats"
        SeatStatus status "FREE | OCCUPIED (joueur assis sans l'appli, marqué par le floor, indépendant des réservations)"
        datetime deletedAt "nullable (place retirée, historique gardé)"
    }

    Reservation {
        string id PK "uuid"
        string userId FK "onDelete Restrict"
        string seatId FK "onDelete Restrict"
        ReservationStatus status "voir cycle de vie"
        datetime arrivalAt "heure d'arrivée prévue, max 2 h après createdAt"
        datetime createdAt
        datetime updatedAt "date du dernier changement de statut"
        datetime seatedAt "nullable, marqué arrivé par le floor"
        datetime leftAt "nullable, a quitté la table"
        datetime cancelledAt "nullable"
    }

    Payment {
        string id PK "uuid"
        string reservationId FK "UK, onDelete Restrict"
        int amount "centimes CHF, jetons prépayés"
        PaymentStatus status "PENDING (défaut) | SUCCEEDED | FAILED | REFUNDED"
        string stripePaymentIntentId UK "idempotence des webhooks"
        string stripeRefundId UK "nullable"
        datetime createdAt
        datetime paidAt "nullable"
        datetime refundedAt "nullable"
    }

    Notification {
        string id PK "uuid"
        string userId FK "onDelete Cascade"
        string reservationId FK "nullable, onDelete Restrict"
        NotificationType type "RESERVATION_CONFIRMED | ..._MODIFIED | ..._CANCELLED | SEAT_FREED"
        json params "valeurs à insérer dans le texte traduit (table, heure...)"
        datetime createdAt
        datetime readAt "nullable = non lue"
    }
```

## Cycle de vie d'une réservation

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT : place choisie, avec prépaiement
    [*] --> CONFIRMED : place choisie, sans prépaiement
    PENDING_PAYMENT --> CONFIRMED : paiement Stripe OK
    PENDING_PAYMENT --> EXPIRED : paiement non abouti en 15 min
    CONFIRMED --> SEATED : le floor le marque arrivé
    CONFIRMED --> CANCELLED : annulation (remboursé)
    CONFIRMED --> NO_SHOW : 30 min après arrivalAt (remboursé)
    SEATED --> COMPLETED : quitte la table
    EXPIRED --> [*]
    CANCELLED --> [*]
    NO_SHOW --> [*]
    COMPLETED --> [*]
```

**Réservation active** = `PENDING_PAYMENT`, `CONFIRMED` ou `SEATED` : elle occupe la place.
Les autres statuts sont terminaux et libèrent la place.
`EXPIRED` et `NO_SHOW` sont appliqués par une tâche planifiée côté back (`@nestjs/schedule`) ; `updatedAt` donne la date du changement.

## Contraintes

| Modèle | Contrainte | Pourquoi |
|---|---|---|
| User | `email` unique | un compte par adresse |
| User | `pseudo` unique, stocké en minuscules + validation NestJS (3-20 caractères, `a-z 0-9 _`) | pas deux joueurs « Alice » et « alice » |
| Membership | `@@unique([userId, casinoId])` | un user ne peut être membre qu'une fois du même casino |
| Membership | `@@index([casinoId])` | « tous les membres du casino X » |
| OAuthAccount | `@@unique([provider, providerAccountId])` | un même id ne peut pas apparaître deux fois chez le même provider |
| OAuthAccount | `@@index([userId])` | « tous les comptes liés d'Alice » |
| PokerTable | `@@index([casinoId])` | « toutes les tables du casino X » |
| PokerTable | `CHECK` SQL (ajouté à la main dans la migration) + validation NestJS | `maxSeats` entre 2 et 10, max 8 en Omaha ; blinds > 0 et `bigBlind >= smallBlind` |
| Seat | `@@unique([tableId, seatNumber])` | un même numéro de place ne peut pas apparaître deux fois sur la même table |
| Reservation | **index unique partiel** `Reservation_active_seat_key` : `UNIQUE ("seatId") WHERE status IN ('PENDING_PAYMENT','CONFIRMED','SEATED')`, ajouté à la main dans la migration | une seule réservation active par place : anti double réservation exigé par le sujet. Vérifié (issue 12) : absent de `schema.prisma` mais `migrate dev` ne le supprime pas (`prisma migrate diff` vide) |
| Reservation | **index unique partiel** `Reservation_active_user_key` : `UNIQUE ("userId") WHERE status IN ('PENDING_PAYMENT','CONFIRMED','SEATED')`, ajouté à la main dans la migration | une seule réservation active par joueur : un compte ne peut pas bloquer une table |
| Reservation | `@@index([userId])` | « mes réservations » |
| Reservation | `@@index([seatId])` | historique d'une place (l'index partiel ne couvre que les réservations actives) |
| Reservation | validation NestJS | `arrivalAt` entre maintenant et maintenant + 2 h |
| Payment | `reservationId` unique | au plus un paiement par réservation (remboursement = même ligne, statut `REFUNDED`) |
| Payment | `stripePaymentIntentId` unique, `stripeRefundId` unique | un webhook Stripe reçu deux fois n'est traité qu'une fois |
| Notification | `@@index([userId, readAt])` | « mes notifications non lues » (badge) |
| Notification | `reservationId` nullable, `onDelete Restrict` | `SEAT_FREED` ne concerne aucune réservation du joueur notifié ; une réservation n'est jamais supprimée (historique), le `Restrict` ne fait que le garantir |

## Règles métier liées au schéma

- **Création d'une table** : ses `Seat` (1 à `maxSeats`) sont créés dans la même transaction.
- **`maxSeats` diminue** : les places en trop reçoivent un `deletedAt` (jamais de `DELETE`, elles ont un historique de réservations).
  Les réservations actives dessus sont déplacées vers des places libres par le code, et le joueur est notifié.
- **`maxSeats` réaugmente** : on restaure les places soft-deletées (`deletedAt = null`) au lieu d'en créer de nouvelles,
  sinon le `@@unique([tableId, seatNumber])` bloque.
- **Pseudo** : obligatoire. C'est lui qui s'affiche aux autres joueurs, jamais le nom réel.
  À l'inscription avec 42, il vaut `42<login>` (par exemple `42jdoe`) et n'est pas modifiable. Le préfixe `42` est réservé :
  `register` le refuse, donc ce pseudo ne peut pas déjà être pris (les logins 42 sont uniques), et un pseudo en `42…`
  vient forcément de 42. Choix fait pour un projet d'école ; à revoir si l'app devient publique ou si on ajoute GitHub / Google.
  Détails dans [`docs/api.md`](api.md#connexion-avec-42).
- **Place libre pour un joueur** = `Seat.status = FREE`, pas de `deletedAt`, et aucune réservation active dessus.
  Le service le vérifie dans une transaction qui verrouille la place (`SELECT ... FOR UPDATE`) : sinon un floor qui passe
  la place en `OCCUPIED` pendant qu'un joueur réserve laisserait passer les deux. Inversement, le floor ne peut pas passer
  en `OCCUPIED` une place qui a une réservation active.
- **Réservation** : on réserve une place libre **maintenant**, pour une arrivée dans les 2 h. Pas de créneaux à l'avance
  (un joueur de poker peut rester 20 min comme 6 h, on ne peut pas prévoir quand la place se libère).
- **Pas de valeurs dérivées stockées** : total des jetons, nombre de réservations, temps à table (`leftAt - seatedAt`)
  se calculent pour le tableau de bord.

## Conventions

- **Argent** : toujours un `Int` en centimes de **CHF** (seule devise, pas d'autre pays prévu), jamais `Float` ni `Decimal` (format natif de Stripe).
- **Données financières** : un `Payment` n'est jamais supprimé (conservation 10 ans, Code des obligations art. 958f).
  Un compte supprimé (RGPD) est **anonymisé** : nom, prénom, email (`deleted-<id>@example.invalid`), date de naissance et téléphone remplacés,
  `passwordHash` à `null`, `deletedAt` renseigné. Le **pseudo est gardé**. Ses `Membership` sont supprimées par le code dans la même transaction
  (le `Cascade` ne se déclenche pas, puisque le User n'est jamais supprimé physiquement) ; `OAuthAccount` est gardé exprès.
  Détail et raisons : [`api.md`, section RGPD](api.md#rgpd).
- **Textes traduits** : la base ne stocke jamais de texte affiché. Une notification stocke un `type` + des `params` ;
  le front choisit la phrase dans la langue de l'utilisateur (`notifications.RESERVATION_CONFIRMED` dans les fichiers i18n).
- **Suppression** : les entités avec un historique (Casino, PokerTable, …) ont un `deletedAt` (soft delete) et des relations en `Restrict`. Les liens (Membership, OAuthAccount) sont en `Cascade`.
- **Pause ≠ suppression** : une table `PAUSED` est invisible pour les joueurs mais réapparaît ; une table avec `deletedAt` n'existe plus pour personne.

## Rôles

- **Joueur** : un `User` sans `Membership`.
- **Gérant / floor** : un `Membership` avec `OWNER` ou `FLOOR`, **par casino**.
- **Admin plateforme** : `User.role = ADMIN`.
