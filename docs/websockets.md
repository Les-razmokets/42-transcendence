# WebSockets (temps réel)

Ce document décrit le temps réel du projet : ce qui existe déjà, ce qui arrive dans les prochaines issues, ce que le backend métier (tables, réservations) doit fournir, et ce que le frontend peut et doit faire. Rédigé avec l'aide d'une IA (Claude), à relire et valider par l'équipe.

État au 2026-12-04 : backend terminé. Issues 1, 2, 3, 5, 6 et 7 terminées (connexion, authentification, rooms, événements métier, snapshot au join, révocation) et limite de débit sur les joins ; les notifications (issue 8) sont abandonnées. Reste le code client (section 5). `table:join` renvoie l'état complet de la table ; ensuite, chaque changement (places, statut, blindes, argent) arrive en temps réel dans la room de la table et dans la room staff du casino.

## En bref

| Sujet | État | Issue |
|---|---|---|
| Connexion authentifiée (cookie de session + Origin) | ✅ prêt | 1–2 |
| Déconnexion automatique à l'expiration de la session | ✅ prêt | 2 |
| Contrat partagé (noms d'événements, payloads, ack, codes d'erreur) dans `@transcendence/shared` | ✅ prêt | 4 (minimal) |
| Rejoindre / quitter la room d'une table (`table:join`, `table:leave`) | ✅ prêt | 3 |
| Rejoindre / quitter la room staff d'un casino (`staff:join`, `staff:leave`) | ✅ prêt | 3 |
| Événements métier : état complet de la table, table supprimée, fin de journée (5 h) | ✅ prêt | 5 |
| Photo de l'état de la table au moment du join (snapshot) | ✅ prêt | 6 |
| Sortie de la room staff quand un membre perd l'accès ; fermeture des sockets de la session au logout | ✅ prêt | 7 |
| Notifications personnelles (paiement confirmé, réservation expirée) | ✖ abandonné (le front interroge en HTTP si besoin) | 8 |
| Limite de débit (rate limiting) par utilisateur sur les joins | ✅ prêt (20 joins / 10 s) | — |
| Signal `stats:changed` pour le dashboard casino (réservation ou paiement changé) | ✅ prêt | TSK-91 |
| Place réservée (`reserved`) dans l'état de la table, rafraîchi à chaque changement de réservation | ✅ prêt | TSK-99 |
| Lobby en direct : room `lobby` (automatique), `lobby:table`, `lobby:table-removed` | ✅ prêt (back) | TSK-101 |

---

## 1. Comment ça marche aujourd'hui

### Connexion

- **URL** : même origine que le site, chemin par défaut `/socket.io/`. nginx le transmet au backend ([`infra/nginx/default.conf`](../infra/nginx/default.conf)). Ce n'est **pas** sous `/api` : les règles de `/api` (limites de débit, préfixe Nest) ne s'appliquent pas.
- **Authentification une seule fois, au handshake** (avant que la connexion existe) :
  - l'en-tête `Origin` doit être **exactement** `FRONTEND_URL` (schéma + hôte + port, sans `/` final) ;
  - le cookie de session doit être valide (même vérification que HTTP).
  - Refus → le client reçoit `connect_error` avec le message générique `unauthorized`, quelle que soit la cause (la vraie cause est seulement dans les logs serveur).
- **Acceptée** → la socket rejoint automatiquement sa room personnelle `user:<userId>` **et** la room `lobby`.
- **Expiration** : quand le JWT expire, le serveur ferme la socket (`disconnect` avec la raison `io server disconnect`). Socket.IO ne se reconnecte **pas** tout seul dans ce cas : il faut se reconnecter après un nouveau login.
- **Logout** : `POST /api/auth/logout` efface le cookie **et** le serveur ferme les sockets de **cette session** (cet onglet et les autres onglets du même navigateur), avec la raison `io server disconnect`. Les autres appareils du même utilisateur restent connectés. Chaque login a son identifiant de session (`jti` dans le JWT, `sessionId` dans `socket.data.user`).
- **Limites connues** :
  - le logout ne révoque pas le JWT ; une copie du cookie reste valide jusqu'à son expiration ;
  - une socket qui se (re)connecte **pendant** le logout (handshake déjà validé, pas encore dans `user:<id>`) n'est pas fermée. Fenêtre de quelques microsecondes, et le cookie est effacé juste après. La vraie correction serait une liste de `jti` révoqués vérifiée à chaque handshake : hors périmètre.

> [!WARNING]
> `FRONTEND_URL` doit être une origine complète, par exemple `https://localhost:8443`. Une valeur comme `127.0.0.1` fait refuser **tous** les navigateurs (et casse CORS et la redirection OAuth).

### Les rooms

Une room est un groupe de sockets côté serveur : un message envoyé à une room atteint toutes les sockets dedans. Les noms sont construits **uniquement** par [`backend/src/websockets/utils/rooms.ts`](../backend/src/websockets/utils/rooms.ts).

| Room | Qui y entre | Comment | Ce qui y sera envoyé |
|---|---|---|---|
| `user:<userId>` | toutes les sockets (onglets) de cet utilisateur | automatique à la connexion | ciblage de toutes les sockets d'un utilisateur (révocation, logout) ; pas de notifications (issue 8 abandonnée) |
| `table:<tableId>` | **tout utilisateur connecté**, si la table et son casino existent et ne sont pas supprimés | `table:join` | état complet de la table : statut, blindes, places, argent sur la table (lecture pour tous, modification réservée au staff en HTTP) |
| `casino:<casinoId>:staff` | membres FLOOR/OWNER de **ce** casino, et les ADMIN globaux | `staff:join` | le même état, pour **toutes** les tables du casino : la page staff suit le casino en un seul join |
| `lobby` | **toutes** les sockets authentifiées | automatique à la connexion (pas de join, donc pas de limite de débit) | `lobby:table` (état complet de **chaque** table, de tous les casinos, quel que soit son statut) et `lobby:table-removed`. Mêmes données que les rooms de table et `GET /api/casinos/:casinoId/tables` : rien de nouveau n'est exposé |

> [!IMPORTANT]
> Les rooms sont **perdues à chaque reconnexion** (une socket reconnectée est une nouvelle socket, seulement dans `user:<id>` et `lobby`, que le serveur lui redonne). Le front doit refaire ses `join` à **chaque** événement `connect`.

### Le contrat (`@transcendence/shared`)

Tout est dans [`shared/src/websockets.types.ts`](../shared/src/websockets.types.ts) : utiliser `WS_EVENTS` et les types, jamais des chaînes tapées à la main.

**Client → serveur**

| Événement | Payload | Réponse (ack) |
|---|---|---|
| `table:join` | `{ casinoId, tableId }` (UUID) | `{ ok: true, snapshot }` (`snapshot` : `Table`, même forme que `table:state`) ou `{ ok: false, code }`. **`ok: false` = pas dans la room**, même après un join précédent réussi |
| `table:leave` | `{ tableId }` (UUID) | **aucune** (fire-and-forget) |
| `staff:join` | `{ casinoId }` (UUID) | `{ ok: true }` ou `{ ok: false, code }`. Accès vérifié en base à chaque join (rôle global et appartenance actuels, pas ceux de la connexion). **`ok: false` = pas dans la room** |
| `staff:leave` | `{ casinoId }` (UUID) | **aucune** |
| `ping` | une chaîne | événement `pong` (test uniquement, ne pas s'en servir) |

**Serveur → client**

| Événement | Payload | Envoyé à | Quand |
|---|---|---|---|
| `table:state` | `Table` (même forme que `GET /api/casinos/:casinoId/tables/:id`, argent et `reserved` compris) | `table:<id>` **et** `casino:<casinoId>:staff` (une seule fois pour une socket dans les deux) | après chaque changement de la table : walk-in, check-in, départ, `PATCH .../state`, `PUT`, et chaque changement de réservation ou de paiement sur une de ses places (TSK-99 : `reserved` a pu changer) |
| `table:removed` | `{ tableId }` | `table:<id>` et `casino:<casinoId>:staff`, puis les sockets sont **sorties** de `table:<id>` (elles restent connectées) | table supprimée (ou introuvable) |
| `lobby:table` | `Table` (le **même** objet que `table:state`) | `lobby` | à chaque `table:state`, comme un événement **séparé** : une socket dans `lobby` et dans `table:<id>` reçoit les deux, une fois chacun. Envoyé quel que soit le statut : c'est le front qui n'affiche que les tables `OPEN` |
| `lobby:table-removed` | `{ tableId }` (même type que `table:removed`) | `lobby` | à chaque `table:removed` (table supprimée, introuvable, ou casino supprimé). Pas pour une table mise en pause : celle-ci arrive en `lobby:table` avec son statut |
| `casino:day-reset` | **aucun** | **toutes** les sockets connectées | cron de 5 h : toutes les places libérées, toutes les réservations en cours terminées |
| `stats:changed` | `{ casinoId }` | `casino:<casinoId>:staff` **seulement** (pas la room de la table) | après un changement de réservation ou de paiement de ce casino : annulation, paiement expiré, no-show (manuel ou automatique), check-in, départ, paiement encaissé, remboursement. Un simple signal, sans chiffres : le front relit `GET /api/casinos/:casinoId/stats` |
| `staff:revoked` | `{ casinoId }` | les sockets de **cet utilisateur** qui sont dans `casino:<casinoId>:staff`, puis elles en sont **sorties** (elles restent connectées et gardent leurs autres rooms) | après un changement de membre (ajout, rôle, retrait), si l'utilisateur n'a plus accès à la room staff |
| `pong` | `{ message }` | la socket qui a envoyé `ping` | test uniquement |

Rien n'est envoyé pour une transition refusée (400, 403, 404, 409) ni pour un GET. Un changement de réservation (création, annulation, expiration, no-show…) envoie `table:state` et `lobby:table` pour la table concernée (TSK-99 : `reserved` a pu changer), et `stats:changed` à la room staff de son casino. Un webhook Stripe rejoué, qui ne change rien en base, n'envoie rien.

**Codes d'erreur** (dans l'ack, jamais de message texte : le front traduit le code)

| Code | Signification | Réaction du front |
|---|---|---|
| `NOT_FOUND` | refusé : n'existe pas, supprimé, mauvais casino, ou pas le droit. **Volontairement indistinct** : on ne révèle pas si un casino existe | afficher « introuvable », ne pas réessayer |
| `INVALID` | payload mal formé (pas un UUID, champ manquant ou en trop) | bug du front : logguer, ne pas réessayer |
| `INTERNAL` | erreur serveur (base de données indisponible…) | proposer de réessayer |
| `RATE_LIMITED` | trop de `table:join` ou de `staff:join` : plus de 20 en 10 s pour cet utilisateur (tous ses onglets ensemble, un compteur par événement). Le join n'est **pas** fait ; la socket reste connectée et garde ses rooms | ne pas réessayer en boucle : attendre quelques secondes (bug du front le plus souvent, un utilisateur normal n'atteint jamais la limite) |
| *(timeout)* | pas de réponse dans le délai | comme `INTERNAL` |

Pas d'événement `exception` : **l'ack est le seul canal d'erreur**.

### Règles côté backend (pour qui ajoute un handler)

Résumé de l'en-tête de [`websockets.gateway.ts`](../backend/src/websockets/websockets.gateway.ts) :

- Réussir en **retournant** l'ack, échouer en **lançant** `WebSocketsException(code, raison)`. Ne jamais retourner `{ ok: false }` soi-même (rien ne serait loggué). `INTERNAL` est réservé au filtre.
- Le payload est une **classe DTO** (`dto/websockets.dto.ts`), pas une interface : sinon rien n'est validé.
- Un handler qui retourne un objet déclare son schéma d'ack avec `@SerializeOptions` (`wsAckSchema`, ou `tableJoinAckSchema` pour `table:join`) : l'intercepteur global de sérialisation s'applique aussi aux WebSockets et rejette toute réponse non déclarée (chaque succès deviendrait `INTERNAL`).
- Ne jamais retourner un objet avec un champ `event` (Nest l'émettrait comme un événement au lieu de répondre à l'ack).
- Les permissions se vérifient **dans le handler** : `@Roles()` sur un handler WS lève une erreur exprès.
- Les erreurs HTTP de Nest (`NotFoundException`…) dans un handler WS deviennent `INTERNAL` : les traduire explicitement.
- **Limite de débit** : un handler qui lit la base se protège avec `@UseGuards(WsThrottlerGuard)` + `@Throttle(...)` ([`utils/websockets.throttler-guard.ts`](../backend/src/websockets/utils/websockets.throttler-guard.ts)). Le guard global `AppThrottlerGuard` ignore les WebSockets exprès : sans ces décorateurs, un handler n'a **aucune** limite.

---

## 2. Ce qui a été fait

| Issue | Contenu | Fichiers principaux |
|---|---|---|
| 1–2 | Gateway, handshake (Origin + cookie), room `user:<id>`, expiration, filtre de logs | `websockets.gateway.ts`, `websockets.logging-exception-filter.ts` |
| 4 (minimal) | Contrat partagé : `WS_EVENTS`, payloads, `wsAckSchema` / `WsAck`, codes, maps typées client↔serveur | `shared/src/websockets.types.ts`, `utils/websockets.types.ts` |
| 3 | `table:join/leave`, `staff:join/leave`, DTO, `WebSocketsException`, filtre qui répond par l'ack, vérification d'accès aux tables | `websockets.gateway.ts`, `dto/`, `utils/` |
| 5 | Émissions des événements de domaine (Fred) ; listener qui relit la table, valide avec `tableSchema` et envoie `table:state` / `table:removed` / `casino:day-reset` | `common/domain-events.ts`, `websockets.listener.ts`, `shared/src/websockets.types.ts` |
| 6 | Snapshot dans l'ack de `table:join` (`tableJoinAckSchema`), accès + snapshot via `TablesService.findById`, sortie de la room sur tout échec | `websockets.gateway.ts`, `shared/src/websockets.types.ts` |
| 7 | `membership.changed` (membres) → revérification de l'accès depuis la base → `staff:revoked` ; `jti` dans le JWT, `session.ended` (logout) → déconnexion des sockets de la session | `casinos-members.service.ts`, `auth.controller.ts`, `auth.service.ts`, `session.service.ts`, `websockets.listener.ts`, `websockets.staff-access.service.ts` |
| — | Limite de débit sur `table:join` / `staff:join` (20 / 10 s par utilisateur et par événement → `RATE_LIMITED`) | `utils/websockets.throttler-guard.ts`, `websockets.gateway.ts` |
| TSK-101 | Room `lobby` rejointe à la connexion ; `lobby:table` à chaque changement de table, `lobby:table-removed` à chaque suppression | `utils/rooms.ts`, `websockets.gateway.ts`, `websockets.listener.ts`, `shared/src/websockets.types.ts` |

Tests : unitaires dans `backend/src/websockets/tests/`, e2e dans `backend/test/websockets.*.e2e-spec.ts`. Lancer les e2e comme le Makefile :

```
docker compose run --build --rm backend npm run test:e2e -- websockets
```

> [!NOTE]
> Le backend lit `@transcendence/shared` via son build (`shared/dist`). Après un merge qui touche `shared/`, lancer `npm run build:shared`, sinon le type-check local échoue sur du code correct.

---

## 3. Décisions par issue

Toutes les issues backend sont terminées ; cette section garde les décisions et leurs raisons. Ce qui reste à faire est côté front (section 5).

### Issue 5 : événements métier (terminée)

Le backend métier émet des **événements de domaine** ; le listener côté WebSockets ([`websockets.listener.ts`](../backend/src/websockets/websockets.listener.ts)) les reçoit et les envoie dans la bonne room. Gardé ici pour les décisions et leurs raisons.

Décisions :

- **Un signal, pas un delta.** Fred émet `table.changed { casinoId, tableId }` ; le listener relit la table et envoie son **état complet** (`tableSchema`, le même schéma que le HTTP) à `table:<id>` **et** à `casino:<id>:staff`.
- **Un seul schéma.** L'argent sur la table est visible par tous ; seul le staff peut le modifier, et ça se vérifie en HTTP, pas en WebSocket.
- **`parse()` avant chaque envoi** : un `server.emit` ne passe pas par le sérialiseur. Si la validation échoue, le listener loggue une erreur et n'envoie rien.
- **Le listener attrape ses erreurs** : un problème WebSocket ne transforme jamais une requête HTTP réussie en 500. Une base indisponible est logguée et n'envoie **rien** (surtout pas `table:removed`).
- **Le listener est asynchrone** (il lit la base) : `emit()` n'attend pas sa fin, donc la réponse HTTP arrive **avant** le message WebSocket. Dans les tests e2e, attendre l'événement au lieu de le vérifier tout de suite.
- **Table supprimée** (`findById` lève `NotFoundException` : supprimée, introuvable, ou casino supprimé) : événement `table:removed { tableId }` dans les deux rooms, puis les sockets sont sorties de `table:<id>`.
- **Cron de 5 h** : un seul événement global `casino.day-reset`, envoyé à **toutes** les sockets ; le front recharge.
- **Réservations** : pas d'événement à elles. Depuis TSK-99, un changement de réservation renvoie l'état de sa table (`table:state`, et `lobby:table` depuis TSK-101). La règle des 2 heures reste une vérification HTTP.
- **Événements manqués** : corrigé par le snapshot de l'issue 6 (refaire le join à chaque `connect`).

### Issue 6 : snapshot au join (terminée)

`table:join` renvoie `{ ok: true, snapshot }` : l'état complet de la table au moment du join. Décisions :

- **Un schéma d'ack dédié**, `tableJoinAckSchema` (succès = `{ ok: true, snapshot }`, échec = le même que les autres) ; `staff:join` garde `wsAckSchema`. Le côté échec est partagé (`wsAckFailureSchema`).
- **Une seule lecture** : `TablesService.findById` fait la vérification d'accès **et** charge le snapshot. `WsTableJoinService` est supprimé. `NotFoundException` → `NOT_FOUND`, avec une raison de log qui nomme la table et le casino.
- **Join d'abord, lecture ensuite** : un changement entre les deux est soit dans le snapshot, soit envoyé en `table:state`. Lire puis joindre pourrait le perdre.
- **Course acceptée** : un `table:state` plus récent peut, dans une fenêtre de quelques millisecondes, arriver **avant** l'ack (donc avant un snapshot plus ancien). L'écran reste alors en retard jusqu'au changement suivant. Jugé acceptable pour le projet (une version par table coûterait des changements dans toutes les transitions).
- **`parse()` du snapshot** avec `tableSchema` dans le handler : une ligne qui casse le contrat donne `INTERNAL`, jamais un snapshot à moitié valide.
- **Tout échec après le join sort la socket de la room** (introuvable, base indisponible, ligne invalide), même si elle y était déjà grâce à un join précédent : `ok: false` veut toujours dire « pas dans la room ».

### Issue 7 : révocation (terminée)

Décisions :

- **Un signal, pas un ordre.** Le service des membres émet `membership.changed { casinoId, userId }` après **chaque** changement réussi (ajout, rôle, retrait), jamais pour un refus. Le listener **revérifie** l'accès (`assertAccess` niveau FLOOR) et ne sort que les sockets refusées. Un ADMIN global qui perd son appartenance garde donc la room.
- **Revérification depuis la base**, pas depuis `socket.data.user` (photo du handshake) : un ADMIN rétrogradé depuis, un utilisateur supprimé (`deletedAt`) ou introuvable sont refusés.
- **`staff:join` suit la même règle** (corrigé après relecture de la PR) : il **rejoint d'abord**, puis vérifie l'accès avec la **même** vérification que le listener (utilisateur relu en base, `deletedAt`, `assertAccess`), et sort de la room si c'est refusé ou si ça échoue. Avant, il vérifiait puis rejoignait : un retrait validé entre les deux n'était pas vu par le listener (socket pas encore dans la room) et la socket restait dans la room staff. Avec « rejoindre puis vérifier », un retrait est soit vu par la vérification, soit trouve la socket déjà dans la room (le listener la sort). Même raisonnement que `table:join` (issue 6). `ok: false` veut toujours dire « pas dans la room ».
- **Changement de rôle global** (`PATCH /api/admin/users/:id` avec `role`) : `user.role-changed { userId }` est émis après l'écriture. Le listener revérifie **chaque** room staff où se trouvent les sockets de cet utilisateur, avec la même règle que `membership.changed`. Un ADMIN rétrogradé reçoit donc `staff:revoked` et sort de ces rooms, sauf celles des casinos dont il est encore membre (FLOOR / OWNER).
- **Ciblage** : seulement les sockets de cet utilisateur (`user:<id>`) **qui sont** dans cette room staff (`to(a).to(b)` est une union, d'où le filtre sur `socket.rooms`). Aucune socket concernée → rien à faire, pas de lecture en base.
- **`staff:revoked { casinoId }`** envoyé à chacune, **puis** sortie de la room. Elles restent connectées.
- **Une erreur n'est pas un refus** : base indisponible → loggué, personne n'est sorti.
- **Logout = cette session seulement.** Le JWT contient un `jti` aléatoire (identifiant de session ; avant, deux logins dans la même seconde donnaient le même token). Le logout lit le cookie, le vérifie (`SessionService.verify`, échec ignoré : le logout répond toujours 204) et émet `session.ended { userId, sessionId }` ; le listener déconnecte les sockets de cet utilisateur avec ce `sessionId`.
- **Effet du déploiement** : les tokens émis avant l'issue 7 n'ont pas de `jti` et sont refusés : chacun doit se reconnecter une fois.
- **Routes ajoutées depuis** :
  - suppression d'un utilisateur : `user.deleted` déconnecte toutes ses sockets ;
  - suppression d'un casino : `table.changed` pour chaque table, donc `table:removed` côté clients. Le staff reste dans la room du casino supprimé, qui ne reçoit plus rien ;
  - rétrogradation d'un ADMIN : `user.role-changed` (voir ci-dessus).

### Issue 8 : notifications (abandonnée)

Paiement confirmé (webhook Stripe), réservation expirée : pas de push WebSocket. Le front recharge ces informations en HTTP quand il en a besoin. La room `user:<id>` existe toujours (elle sert à la révocation et au logout) si le sujet revient un jour.

### TSK-101 : lobby en direct (terminée côté back)

But : le lobby reste à jour sans rafraîchir (places libres sur les cartes, tables qui apparaissent ou disparaissent).

Décisions :

- **Une room `lobby`, rejointe par le serveur à la connexion**, dans le même `join` que `user:<id>`. Pas d'événement `lobby:join` : donc pas de limite de débit à atteindre (le lobby a souvent plus de 20 tables, un join par table l'aurait dépassée), et la room revient seule après une reconnexion. Si ce join échoue, la socket est déconnectée, comme pour `user:<id>`.
- **Un événement séparé, jamais `table:state` dans le lobby** : les pages table et staff écoutent `table:state`, elles recevraient sinon les tables de tous les casinos. `to(a).to(b)` est une union de rooms, avec un seul nom d'événement : d'où deux `emit`.
- **Toujours envoyer à la room `lobby` (`to(lobbyRoom())`), pas `server.emit`** : aujourd'hui toutes les sockets sont dans le lobby, mais le code doit dire à qui il envoie ; le test unitaire du listener échoue si on revient à un envoi à tout le monde.
- **Aucune requête en plus** : `lobby:table` réutilise la table déjà relue et validée pour `table:state`. Une table qui ne passe pas `tableSchema`, ou une base indisponible : rien n'est envoyé au lobby non plus (surtout pas `lobby:table-removed`).
- **Le back envoie toutes les tables, quel que soit leur statut ; le front filtre les `OPEN`.** `GET /api/casinos/:casinoId/tables` renvoie déjà toutes les tables et le lobby filtre déjà les `OPEN` au chargement : la règle « ce que le lobby affiche » reste à **un seul** endroit (le front), pour le chargement comme pour le direct. Filtrer côté back l'aurait dupliquée. Coût : chaque client reçoit aussi les tables en pause et les ignore, négligeable à notre échelle.
- **`lobby:table-removed` veut dire « supprimée »**, pas « plus ouverte ». Même payload que `table:removed` (`TableRemovedPayload`) : même action, même type.
- **Limite connue** : chaque socket reçoit chaque changement de chaque table. Très bien pour quelques dizaines de tables et d'utilisateurs ; à grande échelle, il faudrait une room par casino ou des messages plus petits.

### Limite de débit sur les joins (terminée)

- **Quoi** : `table:join` et `staff:join` (chacun lit la base) sont limités à **20 en 10 s**, **par utilisateur** (`socket.data.user.id` : ouvrir des onglets ou se reconnecter ne remet pas le compteur à zéro) et **par événement** (atteindre la limite de `table:join` ne bloque pas `staff:join`). Les leaves et `ping` ne sont pas limités.
- **Au-delà** : ack `{ ok: false, code: 'RATE_LIMITED' }`, le join n'est pas fait, pas de déconnexion. Les payloads invalides comptent aussi (les guards passent avant la validation).
- **Comment** : `WsThrottlerGuard` étend `ThrottlerGuard` (pas `AppThrottlerGuard`, qui ignore les WebSockets) et l'adapte à une socket (pas d'en-têtes HTTP, compteur par utilisateur, `RATE_LIMITED` au lieu d'un 429). La limite est dans une seule constante, `WS_JOIN_THROTTLE`.
- **`THROTTLE_DISABLED=true`** la coupe, comme pour HTTP (c'est le cas dans les tests e2e ; `websockets.throttling.e2e-spec.ts` la réactive pour lui-même).
- **Limite connue** : le **handshake** n'est pas limité (c'est un middleware, le throttler ne le voit pas) ; chaque connexion coûte une lecture en base (`SessionService.verify`). Le stockage des compteurs est en mémoire, par instance du backend.

---

## 4. Pour Fred (tables et réservations)

Rien à faire côté WebSockets **dans** tes modules : tu ne touches ni aux sockets ni aux rooms. Ce dont l'issue 5 a besoin, c'est que tes transitions **émettent des événements de domaine**.

**Fait (issue 5).** Noms et types des événements : [`backend/src/common/domain-events.ts`](../backend/src/common/domain-events.ts) (`DOMAIN_EVENTS.TABLE_CHANGED`, `DOMAIN_EVENTS.CASINO_DAY_RESET`) : utiliser ces constantes, jamais une chaîne tapée à la main. `EventEmitterModule.forRoot()` est chargé **en dehors** du bloc `SCHEDULER_DISABLED`, pour que les événements restent actifs pendant les tests. Dans un test unitaire, fournir `{ provide: EventEmitter2, useValue: { emit: jest.fn() } }`.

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

Les réservations (création, annulation, expiration, no-show) n'émettent pas `table.changed` elles-mêmes : elles émettent `reservations.changed` (ci-dessous), et le listener renvoie l'état des tables concernées (TSK-99, pour `reserved`).

**Stats (TSK-91).** Chaque changement de réservation ou de paiement émet `reservations.changed { reservationIds }` (`DOMAIN_EVENTS.RESERVATIONS_CHANGED`), après le commit, seulement si une ligne a vraiment changé. Le listener retrouve les casinos de ces réservations et envoie `stats:changed { casinoId }` à la room staff de chacun.

| Émetteur | Méthodes |
|---|---|
| `ReservationsService` | `cancel`, `expirePendingPayments`, `expireNoShows` (crons, une liste d'ids), check-in, départ, no-show du floor |
| `PaymentsService` | paiement encaissé (`payment_intent.succeeded`), remboursement d'une réservation orpheline, `charge.refunded` |

### À ajouter à `tableSchema` (si le front en a besoin)

- `moneyUpdatedAt`, pour afficher la date de la dernière mise à jour de l'argent. Visible par tous, comme le reste.

### À garder en tête

- `TablesService` est exporté et le listener relit les tables avec `findById` : changer ce qu'il renvoie (champs, places filtrées) change aussi ce que reçoivent les sockets. Un champ ajouté au modèle n'est envoyé que s'il est ajouté à `tableSchema`.
- Toute nouvelle transition qui change une table doit appeler `emitTableChanged` après son commit, sinon les écrans ne se mettent pas à jour.
- Toute nouvelle façon de changer une réservation ou un paiement doit émettre `reservations.changed` après son commit (`notifyChanged` dans les deux services), sinon le dashboard stats ne se rafraîchit pas.
- Toute nouvelle façon de changer les droits d'un membre (route, cron, script) doit émettre `membership.changed` après l'écriture, sinon un membre retiré garde la room staff jusqu'à sa déconnexion. Même règle pour le rôle global : émettre `user.role-changed`.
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
   - au logout, appeler `POST /api/auth/logout` : le serveur ferme lui-même les sockets de la session ; un `socket.disconnect()` côté front reste une bonne habitude ;
   - `connect_error` avec `unauthorized` → session absente ou invalide (y compris un ancien token sans `jti`) : renvoyer vers le login, ne pas boucler ;
   - `disconnect` avec la raison `io server disconnect` → session expirée **ou** logout (dans un autre onglet du même navigateur) : renvoyer vers le login.
3. **Page d'une table** : au montage, `table:join { casinoId, tableId }` avec un délai ; au démontage, `table:leave { tableId }` (simple `emit`, pas d'ack). **Refaire le join à chaque `connect`** : l'ack redonne l'état à jour, ce qui rattrape ce qui a été manqué pendant la coupure.
   ```ts
   const ack = await socket
     .timeout(5000)
     .emitWithAck(WS_EVENTS.TABLE_JOIN, { casinoId, tableId }); // rejette au timeout
   if (!ack.ok) return showError(t(`ws.errors.${ack.code}`)); // pas dans la room
   setTable(ack.snapshot); // après le test sur ok, TypeScript sait que snapshot existe
   ```
4. **Page staff d'un casino** : pareil avec `staff:join { casinoId }` / `staff:leave { casinoId }`. Un refus (`NOT_FOUND`) veut dire « pas staff ici » : ne pas afficher la page.
5. **Traductions** : une clé de locale par code (`NOT_FOUND`, `INVALID`, `INTERNAL`, `RATE_LIMITED`) plus le timeout. Le serveur n'envoie jamais de texte.
6. **`useEffect`** : chaque `socket.on(...)` a son `socket.off(...)` dans le cleanup. En mode Strict de React, le double montage fait deux joins : c'est sans danger (joindre deux fois est sans effet).
7. **Données affichées** : page d'une table, l'état initial vient de `ack.snapshot` (plus besoin du GET) ; page staff, charger la liste des tables en HTTP (`GET /api/casinos/:casinoId/tables`). Puis :
   - `table:state` → **remplacer** la table affichée par le payload (c'est l'état complet, pas un delta) ; sur la page staff, remplacer la ligne dont l'`id` correspond ;
   - `table:removed { tableId }` → page de la table : prévenir et quitter la page (la socket n'est plus dans la room) ; page staff : retirer la ligne ;
   - `casino:day-reset` → recharger les données de la page (page table : refaire le `table:join` ; page staff : le GET).
8. **Ordre** : appliquer le snapshot de l'ack, puis chaque `table:state` qui suit. Limite connue : dans une fenêtre de quelques millisecondes, un `table:state` plus récent peut arriver avant l'ack ; l'écran reste alors en retard jusqu'au changement suivant.
9. **Page staff après une coupure** : `staff:join` ne renvoie pas de snapshot ; refaire le GET de la liste à chaque `connect` pour rattraper les événements manqués.
10. **`staff:revoked { casinoId }`** → l'utilisateur n'a plus accès à la page staff de ce casino : prévenir et quitter la page (la socket n'est plus dans la room ; un nouveau `staff:join` donnerait `NOT_FOUND`). Les autres pages (tables, autres casinos) ne sont pas touchées.
11. **Dashboard stats** : sur la page stats d'un casino, faire le `staff:join { casinoId }`, puis à chaque `stats:changed { casinoId }`, relire `GET /api/casinos/:casinoId/stats` avec les mêmes filtres. Un cron qui expire plusieurs réservations d'un coup n'envoie qu'un signal par casino, mais plusieurs actions rapprochées en envoient chacune un : regrouper les relectures (par exemple une seule toutes les 2 secondes au plus). Après une coupure, refaire le GET à chaque `connect`.
12. **Lobby (TSK-101)** : rien à rejoindre, la socket est déjà dans `lobby`. Charger les tables en HTTP comme aujourd'hui, puis :
    - places libres d'une carte = places avec `status === 'FREE'` **et** `!reserved` ;
    - `lobby:table` → si la table est `OPEN` : remplacer la carte de même `id`, ou l'ajouter (nom du casino depuis la liste des casinos ; recharger si le casino est inconnu) ; sinon : retirer la carte ;
    - `lobby:table-removed { tableId }` → retirer la carte (sans effet si elle n'y est pas) ;
    - `socket.off(...)` de chaque écouteur au démontage, comme pour `casino:day-reset`. Après une coupure, refaire le GET à chaque `connect` pour rattraper ce qui a été manqué.

### Ce qui changera avec les prochaines issues

Rien de prévu côté backend : tout ce qui est décrit ci-dessus est en place. Les notifications personnelles (issue 8) sont abandonnées : paiement confirmé, réservation expirée, etc. se lisent en HTTP.

Le contrat partagé est la référence : un événement qui n'est pas dans `WsServerToClientEvents` n'existe pas, et le compilateur refusera de l'écouter.
