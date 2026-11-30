# WebSockets (temps réel)

Ce document décrit le temps réel du projet : ce qui existe déjà, ce qui arrive dans les prochaines issues, ce que le backend métier (tables, réservations) doit fournir, et ce que le frontend peut et doit faire. Rédigé avec l'aide d'une IA (Claude), à relire et valider par l'équipe.

État au 2026-11-30 : issues 1 à 3 terminées (connexion, authentification, rooms). **Aucune donnée métier ne circule encore** par WebSocket : ça commence avec l'issue 5.

## En bref

| Sujet | État | Issue |
|---|---|---|
| Connexion authentifiée (cookie de session + Origin) | ✅ prêt | 1–2 |
| Déconnexion automatique à l'expiration de la session | ✅ prêt | 2 |
| Contrat partagé (noms d'événements, payloads, ack, codes d'erreur) dans `@transcendence/shared` | ✅ prêt | 4 (minimal) |
| Rejoindre / quitter la room d'une table (`table:join`, `table:leave`) | ✅ prêt | 3 |
| Rejoindre / quitter la room staff d'un casino (`staff:join`, `staff:leave`) | ✅ prêt | 3 |
| Événements métier (places, statut de table, argent) | ⬜ bloqué : le backend métier n'émet rien encore | 5 |
| Photo de l'état de la table au moment du join (snapshot) | ⬜ à faire | 6 |
| Exclusion de la room staff quand un membre est retiré ; fermeture des sockets au logout | ⬜ à faire | 7 |
| Notifications personnelles (paiement confirmé, réservation expirée) | ⬜ reporté, seulement si on a le temps | 8 |
| Limite de débit (rate limiting) par utilisateur sur les joins | ⬜ reporté (le code `RATE_LIMITED` existe mais n'est jamais envoyé) | — |

---

## 1. Comment ça marche aujourd'hui

### Connexion

- **URL** : même origine que le site, chemin par défaut `/socket.io/`. nginx le transmet au backend ([`infra/nginx/default.conf`](../infra/nginx/default.conf)). Ce n'est **pas** sous `/api` : les règles de `/api` (limites de débit, préfixe Nest) ne s'appliquent pas.
- **Authentification une seule fois, au handshake** (avant que la connexion existe) :
  - l'en-tête `Origin` doit être **exactement** `FRONTEND_URL` (schéma + hôte + port, sans `/` final) ;
  - le cookie de session doit être valide (même vérification que HTTP).
  - Refus → le client reçoit `connect_error` avec le message générique `unauthorized`, quelle que soit la cause (la vraie cause est seulement dans les logs serveur).
- **Acceptée** → la socket rejoint automatiquement sa room personnelle `user:<userId>`.
- **Expiration** : quand le JWT expire, le serveur ferme la socket (`disconnect` avec la raison `io server disconnect`). Socket.IO ne se reconnecte **pas** tout seul dans ce cas : il faut se reconnecter après un nouveau login.
- **Logout** : `POST /api/auth/logout` efface le cookie mais **ne ferme pas** les sockets déjà ouvertes (corrigé en issue 7). En attendant, c'est au front de fermer sa socket au logout.

> [!WARNING]
> `FRONTEND_URL` doit être une origine complète, par exemple `https://localhost:8443`. Une valeur comme `127.0.0.1` fait refuser **tous** les navigateurs (et casse CORS et la redirection OAuth).

### Les rooms

Une room est un groupe de sockets côté serveur : un message envoyé à une room atteint toutes les sockets dedans. Les noms sont construits **uniquement** par [`backend/src/websockets/utils/rooms.ts`](../backend/src/websockets/utils/rooms.ts).

| Room | Qui y entre | Comment | Ce qui y sera envoyé |
|---|---|---|---|
| `user:<userId>` | toutes les sockets (onglets) de cet utilisateur | automatique à la connexion | notifications personnelles (issue 8, si le temps) |
| `table:<tableId>` | **tout utilisateur connecté**, si la table et son casino existent et ne sont pas supprimés | `table:join` | état complet de la table : statut, blindes, places, argent sur la table (lecture pour tous, modification réservée au staff en HTTP) |
| `casino:<casinoId>:staff` | membres FLOOR/OWNER de **ce** casino, et les ADMIN globaux | `staff:join` | le même état, pour **toutes** les tables du casino : la page staff suit le casino en un seul join |

> [!IMPORTANT]
> Les rooms sont **perdues à chaque reconnexion** (une socket reconnectée est une nouvelle socket, seulement dans `user:<id>`). Le front doit refaire ses `join` à **chaque** événement `connect`.

### Le contrat (`@transcendence/shared`)

Tout est dans [`shared/src/websockets.types.ts`](../shared/src/websockets.types.ts) : utiliser `WS_EVENTS` et les types, jamais des chaînes tapées à la main.

**Client → serveur**

| Événement | Payload | Réponse (ack) |
|---|---|---|
| `table:join` | `{ casinoId, tableId }` (UUID) | `{ ok: true }` ou `{ ok: false, code }` |
| `table:leave` | `{ tableId }` (UUID) | **aucune** (fire-and-forget) |
| `staff:join` | `{ casinoId }` (UUID) | `{ ok: true }` ou `{ ok: false, code }` |
| `staff:leave` | `{ casinoId }` (UUID) | **aucune** |
| `ping` | une chaîne | événement `pong` (test uniquement, ne pas s'en servir) |

**Serveur → client** : seulement `pong` pour l'instant. Les événements métier arrivent en issue 5.

**Codes d'erreur** (dans l'ack, jamais de message texte : le front traduit le code)

| Code | Signification | Réaction du front |
|---|---|---|
| `NOT_FOUND` | refusé : n'existe pas, supprimé, mauvais casino, ou pas le droit. **Volontairement indistinct** : on ne révèle pas si un casino existe | afficher « introuvable », ne pas réessayer |
| `INVALID` | payload mal formé (pas un UUID, champ manquant ou en trop) | bug du front : logguer, ne pas réessayer |
| `INTERNAL` | erreur serveur (base de données indisponible…) | proposer de réessayer |
| `RATE_LIMITED` | prévu, jamais envoyé pour l'instant | réessayer plus tard |
| *(timeout)* | pas de réponse dans le délai | comme `INTERNAL` |

Pas d'événement `exception` : **l'ack est le seul canal d'erreur**.

### Règles côté backend (pour qui ajoute un handler)

Résumé de l'en-tête de [`websockets.gateway.ts`](../backend/src/websockets/websockets.gateway.ts) :

- Réussir en **retournant** l'ack, échouer en **lançant** `WebSocketsException(code, raison)`. Ne jamais retourner `{ ok: false }` soi-même (rien ne serait loggué). `INTERNAL` est réservé au filtre.
- Le payload est une **classe DTO** (`dto/websockets.dto.ts`), pas une interface : sinon rien n'est validé.
- Un handler qui retourne un objet déclare `@SerializeOptions({ schema: wsAckSchema })` : l'intercepteur global de sérialisation s'applique aussi aux WebSockets et rejette toute réponse non déclarée.
- Ne jamais retourner un objet avec un champ `event` (Nest l'émettrait comme un événement au lieu de répondre à l'ack).
- Les permissions se vérifient **dans le handler** : `@Roles()` sur un handler WS lève une erreur exprès.
- Les erreurs HTTP de Nest (`NotFoundException`…) dans un handler WS deviennent `INTERNAL` : les traduire explicitement.

---

## 2. Ce qui a été fait

| Issue | Contenu | Fichiers principaux |
|---|---|---|
| 1–2 | Gateway, handshake (Origin + cookie), room `user:<id>`, expiration, filtre de logs | `websockets.gateway.ts`, `websockets.logging-exception-filter.ts` |
| 4 (minimal) | Contrat partagé : `WS_EVENTS`, payloads, `wsAckSchema` / `WsAck`, codes, maps typées client↔serveur | `shared/src/websockets.types.ts`, `utils/websockets.types.ts` |
| 3 | `table:join/leave`, `staff:join/leave`, DTO, `WebSocketsException`, filtre qui répond par l'ack, vérification d'accès aux tables | `websockets.gateway.ts`, `websockets.join-table.service.ts`, `dto/`, `utils/` |

Tests : unitaires dans `backend/src/websockets/tests/`, e2e dans `backend/test/websockets.*.e2e-spec.ts`. Lancer les e2e comme le Makefile :

```
docker compose run --build --rm backend npm run test:e2e -- websockets
```

> [!NOTE]
> Le backend lit `@transcendence/shared` via son build (`shared/dist`). Après un merge qui touche `shared/`, lancer `npm run build:shared`, sinon le type-check local échoue sur du code correct.

---

## 3. Ce qui reste à faire

### Issue 5 : événements métier (bloquée)

Le backend métier émet des **événements de domaine** ; un listener côté WebSockets (Léo) les reçoit et les envoie dans la bonne room. Bloquée tant que le backend métier n'émet rien (voir section 4).

Décisions prises :

- **Un signal, pas un delta.** Fred émet `table.changed { casinoId, tableId }` ; le listener relit la table et envoie son **état complet** (`tableSchema`, le même schéma que le HTTP) à `table:<id>` **et** à `casino:<id>:staff`.
- **Un seul schéma.** L'argent sur la table est visible par tous ; seul le staff peut le modifier, et ça se vérifie en HTTP, pas en WebSocket.
- **`parse()` avant chaque envoi** : un `server.emit` ne passe pas par le sérialiseur. Si la validation échoue, le listener loggue une erreur et n'envoie rien.
- **Le listener attrape ses erreurs** : un problème WebSocket ne transforme jamais une requête HTTP réussie en 500.
- **Table supprimée** (`deletedAt` rempli) : événement `table:removed { tableId }` dans les deux rooms, puis les sockets sont sorties de `table:<id>`.
- **Cron de 5 h** : un seul événement global `casino.day-reset`, envoyé à **toutes** les sockets ; le front recharge.
- **Réservations** : aucun événement temps réel. La règle des 2 heures reste une vérification HTTP.
- **Événements manqués** : rien avant l'issue 6 (voir section 5).

### Issue 6 : snapshot au join

- `table:join` renverra `{ ok: true, snapshot }` : l'état de la table et de ses places au moment du join, pour que le front n'ait pas à faire un GET séparé.
- La vérification d'accès passera de `WsTableJoinService` à `TablesService.findById` (Fred), qui charge déjà les places.
- Le snapshot sera ajouté à `wsAckSchema`, avec la même forme que les événements de l'issue 5 (`tableSchema`).
- Ordre des messages : si un événement arrive pendant le join, il faudra savoir s'il est plus récent que le snapshot. À décider en issue 6 (probablement un numéro de version croissant).

### Issue 7 : révocation

- Un membre retiré d'un casino (ou un utilisateur supprimé) est sorti de la room staff / déconnecté.
- `POST /logout` ferme aussi les sockets ouvertes.

### Issue 8 : notifications (reportée)

Paiement confirmé (webhook Stripe), réservation expirée : push vers `user:<id>`, ou polling côté front. Seulement si le temps le permet.

---

## 4. Pour Fred (tables et réservations)

Rien à faire côté WebSockets **dans** tes modules : tu ne touches ni aux sockets ni aux rooms. Ce dont l'issue 5 a besoin, c'est que tes transitions **émettent des événements de domaine**.

**Fait.** Noms et types des événements : [`backend/src/common/domain-events.ts`](../backend/src/common/domain-events.ts) (`DOMAIN_EVENTS.TABLE_CHANGED`, `DOMAIN_EVENTS.CASINO_DAY_RESET`) : utiliser ces constantes, jamais une chaîne tapée à la main. `EventEmitterModule.forRoot()` est chargé **en dehors** du bloc `SCHEDULER_DISABLED`, pour que les événements restent actifs pendant les tests. Dans un test unitaire, fournir `{ provide: EventEmitter2, useValue: { emit: jest.fn() } }`.

### Règles

1. **Émettre après le commit**, jamais dans la transaction Prisma (sinon un événement peut partir pour une transaction annulée). Pour `updateState`, qui n'a pas de transaction : émettre après le `update`.
2. **Un seul événement, un simple signal** : `table.changed { casinoId, tableId }`. Pas de nouvelles valeurs, pas d'objet Prisma : le listener relit la table lui-même.
3. **Pas d'événement si la transition est refusée** (409, 404) ou annulée.
4. Bibliothèque : `@nestjs/event-emitter`, installée et enregistrée dans `AppModule` par Fred.

### Événements attendus

| Action (route ou méthode) | Événement de domaine |
|---|---|
| Walk-in `PATCH /casinos/:casinoId/tables/:id/seats/:seatNumber` (`updateSeat`) | `table.changed { casinoId, tableId }` |
| Check-in `POST .../reservations/:id/seat` (`updateSeatedForFloor`) | idem (retrouver le `tableId` depuis la place) |
| Départ `POST .../reservations/:id/leave` (`updateLeavedForFloor`) | idem |
| `PATCH .../tables/:id/state` (`updateState`), statut et/ou argent | idem, **un seul** événement |
| `PUT .../tables/:id` (`updateTable`) | idem |
| `DELETE .../tables/:id` (`deleteTable`) | idem (le listener voit `deletedAt` et envoie `table:removed`) |
| Cron 5 h (`closeCasinoDay`) | `casino.day-reset` (sans données), une seule fois après le `updateMany` |

Les réservations (création, annulation, expiration, no-show) n'émettent **rien** : un spectateur ne voit que FREE / OCCUPIED.

### À ajouter à `tableSchema` (si le front en a besoin)

- `moneyUpdatedAt`, pour afficher la date de la dernière mise à jour de l'argent. Visible par tous, comme le reste.

### Plus tard (issue 6)

- Exporter `TablesService` depuis `TablesModule`, pour que la gateway utilise `findById(casinoId, id)`.
- Ne pas ajouter de message aux exceptions de `CasinosAccessService.assertAccess` : le filtre HTTP les enverrait au client et révélerait si un casino existe.

---

## 5. Pour le frontend

`socket.io-client` est déjà dans `frontend/package.json`, mais aucun code client n'existe encore.

### Faisable dès maintenant

1. **Une seule socket pour toute l'application** (un module ou un contexte), typée avec le contrat partagé. Attention à l'ordre des types : côté client, d'abord ce que le client **écoute**, puis ce qu'il **émet** :
   ```ts
   import { io, type Socket } from 'socket.io-client';
   import type {
     WsServerToClientEvents,
     WsClientToServerEvents,
   } from '@transcendence/shared';

   export const socket: Socket<WsServerToClientEvents, WsClientToServerEvents> =
     io({ autoConnect: false }); // même origine, chemin /socket.io/ par défaut
   ```
2. **Cycle de vie** :
   - `socket.connect()` après un login réussi (le cookie est envoyé automatiquement, même origine) ;
   - `socket.disconnect()` au logout (le serveur ne le fait pas encore, issue 7) ;
   - `connect_error` avec `unauthorized` → session absente ou invalide : renvoyer vers le login, ne pas boucler ;
   - `disconnect` avec la raison `io server disconnect` → session expirée : renvoyer vers le login.
3. **Page d'une table** : au montage, `table:join { casinoId, tableId }` avec un délai ; au démontage, `table:leave { tableId }` (simple `emit`, pas d'ack). **Refaire le join à chaque `connect`.**
   ```ts
   const ack = await socket
     .timeout(5000)
     .emitWithAck(WS_EVENTS.TABLE_JOIN, { casinoId, tableId }); // rejette au timeout
   if (!ack.ok) showError(t(`ws.errors.${ack.code}`));
   ```
4. **Page staff d'un casino** : pareil avec `staff:join { casinoId }` / `staff:leave { casinoId }`. Un refus (`NOT_FOUND`) veut dire « pas staff ici » : ne pas afficher la page.
5. **Traductions** : une clé de locale par code (`NOT_FOUND`, `INVALID`, `INTERNAL`, `RATE_LIMITED`) plus le timeout. Le serveur n'envoie jamais de texte.
6. **`useEffect`** : chaque `socket.on(...)` a son `socket.off(...)` dans le cleanup. En mode Strict de React, le double montage fait deux joins : c'est sans danger (joindre deux fois est sans effet).
7. **Données affichées** : continuer à charger la table et ses places en HTTP (`GET /api/casinos/:casinoId/tables/:id`). Aucun événement ne met encore la page à jour.

### Ce qui changera avec les prochaines issues

| Issue | Changement côté front |
|---|---|
| 5 | Nouveaux événements serveur → client dans `WsServerToClientEvents` (noms à venir) : l'**état complet** de la table (même forme que le GET HTTP) à chaque changement, à remplacer tel quel dans l'affichage ; `table:removed { tableId }` → quitter la page de la table ; un événement de fin de journée (5 h) → recharger les données. Le GET HTTP reste utile au premier affichage. **Limite connue** : une socket déconnectée quelques secondes rate les événements ; l'écran peut rester en retard jusqu'au changement suivant ou un rafraîchissement (corrigé par le snapshot de l'issue 6). |
| 6 | L'ack de `table:join` contiendra `snapshot` : il pourra remplacer le GET initial. Prévoir de lire `ack.snapshot` quand il apparaît dans le type. |
| 7 | Le serveur fermera lui-même les sockets au logout et sortira de la room staff un membre retiré : gérer la sortie de la page staff. |
| 8 | Éventuellement des notifications personnelles (paiement, réservation expirée) : sinon, polling. |

Tant que ces événements n'existent pas dans le type partagé, le compilateur refusera de les écouter : c'est voulu, ça évite d'écrire du code pour des événements qui n'existent pas encore.
