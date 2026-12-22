# `features/`

> **Les écrans de l'application, regroupés par domaine métier.**
> C'est ici que l'interface rencontre les données : une feature assemble les composants du design system, appelle l'API et gère l'état de ses écrans.

Vue d'ensemble du frontend : [`docs/frontend.md`](../../../docs/frontend.md).

> [!NOTE]
> **Statut : vide pour l'instant.** Les dossiers ne contiennent qu'un `.gitkeep`. Ce document décrit ce qui est **prévu**.

## Les domaines

| Dossier | Domaine | Écrans prévus | Module backend correspondant |
|---|---|---|---|
| `auth/` | Authentification | Connexion, inscription, déconnexion | `auth/`, `users/` |
| `account/` | Compte de l'utilisateur | Profil, réglages, mes réservations, confirmation et QR code | `users/`, `reservations/` |
| `lobby/` | Accueil et exploration | Liste des casinos et des tables, filtres | `casinos/`, `tables/` |
| `table/` | Une table et sa réservation | Vue de la table (3D), choix d'une place, buy-in, paiement : tout le parcours qui se passe par-dessus la scène 3D | `tables/` (tables et places), `reservations/` |

Le découpage suit celui du backend (voir [`docs/architecture.md`](../../../docs/architecture.md)). Exception : la réservation. Côté backend, c'est le module `reservations/`. Côté front, on **réserve** dans `table/` (le parcours se déroule par-dessus la scène 3D, sans changer de page) et on **consulte** ses réservations dans `account/`. À la fin du paiement, `table/` navigue vers la page de la réservation dans `account/` : aucune des deux features n'importe l'autre.

## Ce qu'une feature a le droit d'importer

```mermaid
flowchart TD
    F[features/table] --> DS[design-system/]
    F --> LIB[lib/]
    F --> T[three/]
    F -. ❌ interdit .-> F2[features/account]
```

- ✅ Le design system (primitives, composites, tokens).
- ✅ `lib/` : client API, i18n, formateurs.
- ✅ `three/` : la scène 3D, surtout pour `table/` et `lobby/`.
- ❌ **Une autre feature.** Si `table` et `account` ont besoin de la même chose, cette chose monte dans `lib/` (si c'est du code sans JSX) ou dans le design system (si c'est un composant générique).

**Pourquoi ?** Pour que chaque domaine puisse évoluer seul. Si `table` dépendait d'un composant interne d'`account`, le renommer casserait la réservation.

## Le parcours de paiement (`table/`)

Le back garde une réservation `PENDING_PAYMENT` pendant 15 min et n'autorise qu'une réservation active par joueur. Le front crée donc cette réservation **le plus tard possible** : un joueur qui ouvre la modale puis la ferme ne bloque rien.

```mermaid
sequenceDiagram
    actor J as Joueur
    participant P as TablePage
    participant M as PayementModal
    participant B as Back
    participant S as Stripe
    J->>P: Continuer (place, buy-in, heure)
    P->>M: ouvre la modale (aucun appel API)
    J->>M: Payer
    M->>S: elements.submit() (vérifie la carte)
    M->>P: preparer()
    P->>B: POST /reservations (PENDING_PAYMENT)
    P->>B: POST /reservations/:id/payment
    B-->>P: clientSecret
    M->>S: confirmPayment(clientSecret)
    M->>P: onPaid → /reservations/:id
```

- **« Continuer »** remplit seulement l'état `demande`. Le formulaire Stripe s'affiche sans `clientSecret` (mode intent différé : `mode: 'payment'`, `amount`, `currency`).
- **« Payer »** : si la carte est mal saisie, rien n'est créé. Sinon `preparer()` crée la réservation puis le paiement, et la modale confirme avec le `clientSecret` reçu.
- **Relancer un paiement** : l'état `paiement` garde la réservation créée. Même place et même heure (après une carte refusée par exemple) → on la réutilise, le back met à jour l'intent existant. Si la page l'a oubliée (rechargement, changement de page), le 409 du back déclenche un `GET /reservations` pour la retrouver.
- **Autre réservation en attente** (autre place ou autre heure) → message `table.paiement.erreurAutreEnAttente` : elle se libère seule en 15 min au plus.

> [!NOTE]
> Limite connue : une réservation abandonnée **après** le clic sur « Payer » (carte refusée, 3DS annulé) bloque encore jusqu'à 15 min, car le back n'accepte `DELETE /reservations/:id` que sur une réservation `CONFIRMED`.

## Organisation interne d'une feature

Une feature commence à plat. Quand elle grossit, on range par **écran ou étape** dans des sous-dossiers, comme `admin/` (`users/`, `tables/`…). À la racine de la feature reste ce que plusieurs sous-dossiers partagent : `api.ts`, `format.ts`, un layout, une feuille de style commune.

```text
features/
├── auth/
│   ├── api.ts, validation.ts   # partagés par la connexion et l'inscription
│   ├── Auth.module.css         # style commun aux trois pages
│   ├── login/                  # LoginPage
│   └── register/               # RegisterPage, SignupFortyTwoPage (42)
├── account/
│   ├── api.ts, format.ts       # appels et formatage communs
│   ├── CompteLayout.tsx        # menu de Mon compte, autour des sous-pages
│   ├── reservations/           # AccountPage : mes réservations
│   ├── informations/           # InformationsPage
│   ├── parametres/             # ParametresPage
│   ├── confirmation/           # ConfirmationPage (après le paiement)
│   └── fenetres/               # FenetreQr, FenetreAnnulation, FenetreSuppression + Fenetres.module.css
├── lobby/                      # petit : reste à plat
└── table/
    ├── TablePage.tsx, LegendePlaces.tsx, loader.ts, api.ts, format.ts
    ├── buyin/                  # BuyIn : montant et heure d'arrivée
    ├── payment/                # PayementModal : Stripe
    └── direct/                 # useTableEnDirect : la table en temps réel (WebSocket)
```

Chaque test reste à côté du fichier qu'il teste.

> [!TIP]
> **Composant de feature ou du design system ?** Si on peut l'utiliser ailleurs en changeant seulement ses props, il va dans le design system. S'il connaît le métier (une `Reservation`, un statut de paiement…), il reste dans la feature.

## Ce qu'on ne met pas ici

- Des composants visuels génériques → `design-system/`
- Le client HTTP, les formateurs, l'i18n → `lib/`
- La scène Three.js, les modèles 3D → `three/`
