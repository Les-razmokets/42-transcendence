# API backend : routes et utilisation

Ce document liste les routes du backend NestJS et explique comment le frontend doit les appeler : URL, authentification par cookie, format des erreurs, limites de requêtes. Rédigé avec l'aide d'une IA (Claude), à relire et valider par l'équipe.

> [!NOTE]
> Pour la liste de toutes les routes sur une page (conditions et rôle de chaque route), voir [`docs/routes.md`](routes.md).
> Pour le partage des types et des schémas entre back et front, voir [`docs/shared.md`](shared.md).
> Pour le routage `/api` dans nginx, voir [`docs/nginx.md`](nginx.md).

## Sommaire

1. [Appeler l'API](#1-appeler-lapi)
2. [Authentification](#2-authentification)
3. [Erreurs](#3-erreurs)
4. [Limites de requêtes](#4-limites-de-requêtes)
5. [Routes](#5-routes)
6. [Ajouter une route](#6-ajouter-une-route)

---

## 1. Appeler l'API

- **URL de base** : `https://localhost/api`. Nginx est le seul point d'entrée : il envoie `/api/*` au backend et tout le reste au frontend. Le préfixe `/api` vient de `app.setGlobalPrefix('api')` dans `backend/src/app.config.ts`.
- **Format** : JSON en entrée comme en sortie. Il faut envoyer `Content-Type: application/json` avec chaque corps de requête.
- **Dates** : les dates sont des chaînes ISO 8601 (`2026-11-07T20:00:00.000Z`). Seul `birthDate` à l'inscription s'écrit au format `YYYY-MM-DD`.
- **Identifiants** : tous les `:id` sont des UUID. Un id mal formé renvoie 400 avant même d'interroger la base.
- **Champs inconnus** : le backend refuse tout champ qui n'est pas prévu dans le corps de la requête (400, à cause de `forbidNonWhitelisted`). Il ne l'ignore pas.
- **Réponses filtrées** : chaque route déclare un schéma de réponse avec `@SerializeOptions`, et le backend ne renvoie que les champs de ce schéma. Un mot de passe ou un `deletedAt` ne peut donc pas sortir par accident.

Exemple d'appel depuis le front :

```ts
const res = await fetch('/api/reservations', {
  method: 'POST',
  credentials: 'include', // obligatoire : envoie le cookie de session
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ seatId, arrivalAt: arrivalAt.toISOString() }),
});
if (!res.ok) {
  const error = await res.json(); // { statusCode, message, error }
  // ...
}
const reservation: Reservation = await res.json();
```

## 2. Authentification

### Route publique ou route privée

- **Privée** (par défaut) : il faut être connecté. Sans session valide, la route renvoie **401**.
- **Publique** : marquée `@Public()` dans le contrôleur. Tout le monde peut l'appeler.

Toutes les routes sont privées par défaut, parce que le garde d'authentification est global (`APP_GUARD` dans `backend/src/auth/auth.module.ts`). Si on oublie `@Public()`, la route est donc fermée au lieu d'être ouverte par erreur.

### Le cycle d'une session

```mermaid
sequenceDiagram
    participant F as Front (navigateur)
    participant B as Backend

    F->>B: GET /api/auth/session (pas encore de cookie)
    B-->>F: 200 { user: null }

    F->>B: POST /api/auth/login { email, password }
    B-->>F: 200 + profil<br/>Set-Cookie: access_token=<JWT> (httpOnly)
    Note over F: le navigateur garde le cookie,<br/>le JS ne peut pas le lire

    F->>B: GET /api/users/me (cookie envoyé automatiquement)
    Note over B: AuthGuard vérifie le JWT<br/>et retrouve l'utilisateur
    B-->>F: 200 + profil

    F->>B: POST /api/auth/logout
    B-->>F: 204, cookie effacé
    F->>B: GET /api/users/me
    B-->>F: 401
    F->>B: GET /api/auth/session
    B-->>F: 200 { user: null }
```

1. **Connexion** : `POST /api/auth/login` vérifie l'email et le mot de passe. Le backend crée alors un **JWT** signé (HS256) qui contient l'id et le rôle de l'utilisateur, et le pose dans le cookie `access_token`.
2. **Requêtes suivantes** : le navigateur renvoie le cookie tout seul. Avant chaque route privée, `AuthGuard` (`backend/src/auth/auth.guard.ts`) vérifie :
   - que le cookie est présent ;
   - que la signature du JWT est valide et qu'il n'a pas expiré ;
   - que l'utilisateur existe toujours et n'est pas supprimé.

   Si un de ces contrôles échoue, la route renvoie 401. Sinon, `req.user = { id, role }` est disponible dans la route grâce à `@CurrentUser()`.
3. **Déconnexion** : `POST /api/auth/logout` efface le cookie.

### Le cookie

| Option | Valeur | Pourquoi |
|---|---|---|
| Nom | `access_token` | |
| `httpOnly` | `true` | Le JavaScript ne peut pas le lire : un script injecté (XSS) ne peut pas voler la session |
| `sameSite` | `lax` | Le cookie n'est pas envoyé par les requêtes `POST` venant d'autres sites (protection CSRF) |
| `secure` | `true` en production | Le cookie ne passe que par HTTPS |
| Durée de vie | `JWT_EXPIRES_IN_SECONDS` (`.env`, 3600 s par défaut) | Après ce délai, la route renvoie 401 et il faut se reconnecter |

### Ce que ça implique pour le front

- **Envoyer le cookie** : il faut ajouter `credentials: 'include'` à chaque `fetch`. Sans ça, le navigateur n'envoie pas le cookie et toutes les routes privées renvoient 401.
- **Ne pas stocker le jeton** : le front ne le voit jamais, et il n'y a rien à mettre dans `localStorage`.
- **Savoir si l'utilisateur est connecté** : appeler `GET /api/auth/session`. Toujours 200 : `{ user }` s'il est connecté, `{ user: null }` sinon. Ne pas utiliser `GET /api/users/me` pour ça : il répond 401 quand personne n'est connecté, et le navigateur affiche chaque 4xx en rouge dans la console (voir [`GET /api/auth/session`](#get-apiauthsession)).
- **Gérer le 401** : sur n'importe quelle route, il veut dire « session absente ou expirée ». Le front redirige alors vers la page de connexion.
- **Ne pas envoyer d'id utilisateur** : le backend prend l'identité dans le JWT, pas dans le corps de la requête. Le front ne peut pas agir au nom d'un autre joueur.

### Rôles de casino

Les routes sous `/api/casinos/:casinoId/...` qui modifient un casino exigent un **rôle dans ce casino** (table `Membership`), vérifié par `CasinoRoleGuard` (`@RequireCasinoRole(...)`, `backend/src/casinos/`).

| Rôle | Peut faire |
|---|---|
| `OWNER` | Tout ce que fait `FLOOR`, plus la configuration des tables (création, `PUT`, suppression) |
| `FLOOR` | État des tables et des places, liste floor des réservations, check-in, départ, no-show |

- **Hiérarchie** : `OWNER` passe partout où `FLOOR` est demandé.
- **Admin** : un compte `ADMIN` (rôle global) passe toutes les vérifications de rôle de casino.
- **Pas membre du casino** (ou casino inconnu ou supprimé) : **404**, comme si le casino n'existait pas. On ne révèle pas son existence.
- **Membre avec un rôle trop faible** (`FLOOR` sur une route `OWNER`) : **403**.

## 3. Erreurs

Toutes les erreurs suivent le format par défaut de NestJS :

```json
{ "statusCode": 409, "message": "This seat already has an active reservation", "error": "Conflict" }
```

Pour une erreur de validation (400), `message` est un **tableau**, avec un élément par champ invalide :

```json
{ "statusCode": 400, "message": ["email must be an email"], "error": "Bad Request" }
```

| Code | Signification |
|---|---|
| 400 | Corps ou paramètre invalide, champ en trop, règle métier non respectée (casino fermé, blinds incohérentes…) |
| 401 | Pas connecté, session expirée, ou identifiants incorrects au login |
| 403 | Connecté, mais rôle insuffisant (rôle global ou rôle de casino, voir [Rôles de casino](#rôles-de-casino)) |
| 404 | Ressource introuvable ou supprimée, ressource d'un autre casino, ou casino dont on n'est pas membre |
| 409 | Conflit : email ou pseudo déjà pris, place déjà réservée, transition de statut impossible… |
| 429 | Trop de requêtes (voir la section suivante) |
| 503 | Base de données injoignable (`/api/health`) |

## 4. Limites de requêtes

Un `ThrottlerGuard` global limite le nombre de requêtes par IP (`backend/src/app.module.ts`). Au-delà de la limite, la route renvoie **429**.

| Portée | Limite |
|---|---|
| Par défaut | 300 requêtes par minute |
| `POST /api/auth/register` | 3 par minute |
| `POST /api/auth/login` | 5 par minute (protection contre le brute-force) |
| `GET /api/auth/42`, `GET /api/auth/42/callback`, `POST /api/auth/42/complete` | 5 par minute chacune |
| `/api/health` | Aucune limite |

L'IP du client est celle transmise par nginx (`X-Forwarded-For`, avec `trust proxy` activé). En test, on peut couper la limite avec `THROTTLE_DISABLED=true`.

## 5. Routes

**Privé** : il faut être connecté. **Public** : accessible sans connexion. **`OWNER`** / **`FLOOR`** : il faut ce rôle (ou plus) dans le casino de l'URL, voir [Rôles de casino](#rôles-de-casino).

### Santé

| Méthode | Route | Accès | Corps | Réponse |
|---|---|---|---|---|
| GET | `/api` | Privé | – | Chaîne "hello" (route de démo) |
| GET | `/api/health` | Public | – | `{ status }`, ou 503 si la base est injoignable |
| POST | `/api/health` | Public | `{ name }` | Route de test |

### Authentification

| Méthode | Route | Accès | Corps | Réponse |
|---|---|---|---|---|
| POST | `/api/auth/register` | Public | Voir ci-dessous | 201 + profil (`myProfileUserSchema`) |
| POST | `/api/auth/login` | Public | `email`, `password` | 200 + profil, et pose le cookie |
| POST | `/api/auth/logout` | Public | – | 204, et efface le cookie |
| GET | `/api/auth/session` | Public | – | 200 + `{ user }` (profil de `GET /api/users/me`) ou `{ user: null }`, jamais 401 (voir ci-dessous) |

Corps de `register` :

| Champ | Règle |
|---|---|
| `firstName`, `lastName` | Obligatoires, 50 caractères max (espaces retirés au début et à la fin) |
| `pseudo` | De 1 à 20 caractères, `a-z`, `0-9`, `_` et `-` uniquement (passé en minuscules). Ne peut pas commencer par `42` (préfixe réservé aux comptes 42, voir plus bas) |
| `email` | Email valide, 254 caractères max (passé en minuscules) |
| `password` | Mot de passe fort (8 caractères minimum, avec une minuscule, une majuscule, un chiffre et un symbole), 128 caractères max |
| `birthDate` | `YYYY-MM-DD`, 18 ans minimum, pas avant 1900 |
| `phone` | Optionnel, numéro suisse |

Erreurs : 409 si l'email ou le pseudo est déjà pris. Au login, 401 `Invalid credentials` si l'email ou le mot de passe est faux (le message ne dit pas lequel des deux).

> [!NOTE]
> L'inscription **ne connecte pas** l'utilisateur : il faut appeler `login` ensuite.

#### `GET /api/auth/session`

Dit au front si quelqu'un est connecté, **sans jamais répondre 401**. Le front l'appelle au chargement de chaque page (`SessionProvider`).

| Cas | Réponse |
|---|---|
| Session valide | **200** `{ user }`, avec exactement le profil de `GET /api/users/me` (`myProfileWithMembershipsSchema` : rôle relu en base, appartenances aux casinos comprises) |
| Pas de cookie, cookie vide, invalide, expiré ou falsifié ; utilisateur supprimé | **200** `{ user: null }`, la même réponse quelle que soit la cause |
| Vraie panne (base de données indisponible…) | **500** : une panne n'est jamais présentée comme « pas connecté » |

Pourquoi cette route existe :

- **« Pas connecté » est un état normal, pas une erreur.** Avec `GET /api/users/me`, chaque visiteur non connecté recevait un 401, et le navigateur affiche toute réponse 4xx en rouge dans la console, même quand le code la gère. La grille d'évaluation demande une console sans erreur.
- **`GET /api/users/me` ne change pas** : il reste privé (401 sans session). Les autres routes privées gardent leur 401 pour une session absente ou expirée.

Règles :

- **Toujours un objet `{ user }`**, jamais un `null` nu : le corps reste du JSON valide pour `res.json()`, et on peut ajouter un champ plus tard sans casser le front.
- **La route ne touche pas au cookie** : un cookie invalide ou expiré n'est pas effacé (pas d'effet de bord sur un GET). Il est remplacé au prochain login ou effacé au logout.
- Code : `checkSession` dans `backend/src/auth/auth.controller.ts`. Il réutilise `SessionService.verify` (même vérification que `AuthGuard`) et `UsersService.me`. Seule une `UnauthorizedException` devient `{ user: null }`. Tests : `backend/test/auth.session.e2e-spec.ts`.

### Connexion avec 42

| Méthode | Route | Accès | Corps | Réponse |
|---|---|---|---|---|
| GET | `/api/auth/42` | Public | – | 302 vers la page d'autorisation de 42 |
| GET | `/api/auth/42/callback` | Public | – (appelée par 42) | 302 vers le front, voir le tableau des redirections |
| POST | `/api/auth/42/complete` | Public | `birthDate` (`YYYY-MM-DD`) | 201 + profil (`myProfileUserSchema`), et pose le cookie de session |

#### Le parcours

```mermaid
sequenceDiagram
    participant F as Front (navigateur)
    participant B as Backend
    participant P as 42 (intra)

    F->>B: GET /api/auth/42 (navigation, pas fetch)
    B-->>F: 302 vers 42 + cookie oauth_token (state)
    F->>P: l'utilisateur se connecte et autorise l'app
    P-->>F: 302 vers /api/auth/42/callback?code=…&state=…
    F->>B: GET /api/auth/42/callback (cookie oauth_token envoyé)
    Note over B: vérifie le state,<br/>échange le code contre le profil 42
    alt compte 42 déjà lié
        B-->>F: 302 vers FRONTEND_URL + cookie access_token
    else nouveau compte
        B-->>F: 302 vers /signup/42 + cookie pending_token
        F->>B: POST /api/auth/42/complete { birthDate }
        B-->>F: 201 + profil + cookie access_token
    else erreur
        B-->>F: 302 vers /login?error=oauth
    end
```

1. **Démarrer** : le bouton « Se connecter avec 42 » est un **lien** vers `/api/auth/42` (`<a href>` ou `window.location`), pas un `fetch`. Le navigateur doit suivre les redirections jusqu'à 42 puis revenir.
2. **Callback** : 42 renvoie le navigateur vers `/api/auth/42/callback`. Le backend vérifie que le paramètre `state` correspond au cookie `oauth_token` (protection CSRF), puis récupère le profil 42. Cette route ne renvoie **jamais de JSON** : elle redirige toujours vers le front.
3. **Finaliser l'inscription** : pour un nouveau compte, la page `/signup/42` du front demande la date de naissance, puis appelle `POST /api/auth/42/complete` avec `credentials: 'include'`. Le compte est créé à ce moment-là, pas avant.

#### Les redirections du callback

| Cas | Redirection | Cookie posé |
|---|---|---|
| Compte 42 déjà lié | `FRONTEND_URL` | `access_token` (session normale) |
| Compte 42 inconnu | `FRONTEND_URL/signup/42` | `pending_token` (10 minutes) |
| Toute erreur | `FRONTEND_URL/login?error=oauth` | aucun |

« Toute erreur » regroupe : `state` absent ou différent du cookie, `code` absent, refus ou panne de 42, compte supprimé, email déjà utilisé par un autre compte. Le backend renvoie **la même redirection** dans tous les cas, exprès : il ne dit pas lequel. Le front affiche un message générique, par exemple « Connexion avec 42 impossible. Si vous avez déjà un compte, connectez-vous avec votre mot de passe. »

Après une redirection vers `FRONTEND_URL`, le front appelle `GET /api/users/me` pour charger l'utilisateur, comme après un login classique.

#### `POST /api/auth/42/complete`

- **Corps** : uniquement `birthDate`, avec les mêmes règles qu'à l'inscription (18 ans minimum). Tout autre champ (`email`, `pseudo`…) renvoie 400 : l'identité vient du profil 42, jamais du front.
- **Compte créé** : email, prénom et nom repris de 42. Pseudo `42<login>` (par exemple `42jdoe`). Pas de mot de passe.
- **Erreurs** :

| Code | Cas | Ce que fait le front |
|---|---|---|
| 400 | Date de naissance invalide ou moins de 18 ans | Affiche l'erreur sur le champ |
| 401 | Cookie `pending_token` absent, invalide ou expiré (plus de 10 minutes) | Propose de recommencer la connexion avec 42 |
| 409 | Compte déjà créé (double envoi), ou email ou pseudo pris entre-temps | Message générique, le message ne dit pas quel champ |

#### Les cookies

| Cookie | Contenu | Path | Durée |
|---|---|---|---|
| `oauth_token` | `state` aléatoire (32 octets en hex) | `/api/auth/42` | 10 minutes, effacé au callback |
| `pending_token` | JWT signé avec `OAUTH_PENDING_SECRET` (profil 42) | `/api/auth/42` | 10 minutes, effacé après `complete` |
| `access_token` | La session normale (voir la [section 2](#2-authentification)) | `/` | `JWT_EXPIRES_IN_SECONDS` |

Les deux cookies OAuth sont `httpOnly` et `sameSite: lax`, comme la session. Leur `path` les limite aux routes 42 : le navigateur ne les envoie nulle part ailleurs. Nginx ne doit donc **pas** retirer le préfixe `/api`, sinon le navigateur ne les renvoie plus.

`pending_token` est signé avec un secret **différent** de celui de la session : il ne peut pas servir à se connecter, et `AuthGuard` le refuse (401).

#### Règles de sécurité retenues

- **Email (option A)** : on fait confiance à l'email fourni par 42, parce que c'est 42 qui l'attribue et le vérifie (`login@student.42xxx.fr`). Si un compte existe déjà avec cet email, la connexion est **refusée**. Il n'y a **aucune liaison automatique** à un compte existant. Ce choix ne vaut que pour un fournisseur qui vérifie les emails : il faudra le revoir avant d'ajouter GitHub ou Google.
- **Préfixe `42` réservé** : un pseudo qui commence par `42` vient forcément de 42 OAuth. `register` refuse ce préfixe : sinon quelqu'un pourrait prendre `42jdoe` avant le vrai jdoe, qui ne pourrait plus jamais s'inscrire. Les constantes (`OAUTH_PSEUDO_PREFIX`, `PSEUDO_PATTERN`, `PSEUDO_MAX_LEN`) sont dans `shared/src/pseudo.ts`.
- **Compte 42 seul** : un compte créé par 42 n'a pas de mot de passe. `POST /api/auth/login` le refuse avec le 401 générique habituel.
- **Compte supprimé** : la suppression (RGPD) efface le lien 42 (`OAuthAccount`). Une nouvelle connexion 42 de la même personne passe par l'inscription normale et crée un nouveau compte ; l'ancien reste anonyme.

#### Configuration (`.env`)

| Variable | Exemple | Rôle |
|---|---|---|
| `FORTY_TWO_UID` | `u-s4t2ud-…` | Identifiant (public) de l'application sur l'intra 42 |
| `FORTY_TWO_SECRET` | `s-s4t2ud-…` | Secret de l'application 42. **Dans Vault**, pas dans le `.env` : se saisit avec `make vault-secrets` (voir `docs/vault.md`) |
| `FORTY_TWO_CALLBACK_URL` | `https://localhost/api/auth/42/callback` | Doit être **identique** à l'URL de redirection déclarée sur l'intra |
| `FORTY_TWO_BASE_URL` | `https://api.intra.42.fr` | |
| `FORTY_TWO_AUTHORIZE`, `FORTY_TWO_TOKEN`, `FORTY_TWO_PROFILE` | `/oauth/authorize`, `/oauth/token`, `/v2/me` | Chemins ajoutés à `FORTY_TWO_BASE_URL` |
| `FORTY_TWO_TIMEOUT` | `5000` | Délai max d'un appel à 42, en ms (entier positif) |
| `OAUTH_PENDING_SECRET` | – | Secret du `pending_token`, **différent** de `JWT_SECRET`. **Dans Vault** : généré au premier lancement, comme `JWT_SECRET` |
| `FRONTEND_URL` | `https://localhost` | Base des redirections. Doit contenir le schéma (`https://`) |

Le backend refuse de démarrer si une de ces variables manque. En test, `backend/test/setup-env.ts` leur donne des valeurs factices : les tests n'appellent jamais 42.

### Utilisateurs

| Méthode | Route | Accès | Réponse |
|---|---|---|---|
| GET | `/api/users/me` | Privé | Profil complet de l'utilisateur connecté |
| PATCH | `/api/users/me` | Privé | Modifie son profil, renvoie le profil complet (200) |
| DELETE | `/api/users/me` | Privé | Supprime son compte (anonymisation), efface le cookie (204) |
| GET | `/api/users/me/export` | Privé | Export de toutes ses données en JSON (200) |
| GET | `/api/users/:id` | Public | Profil public : `{ pseudo }`. 404 si l'utilisateur est introuvable ou supprimé |

Profil complet (`myProfileWithMembershipsSchema`) : `id`, `email`, `pseudo`, `firstName`, `lastName`, `phone` (ou `null`), `birthDate`, `role`, `createdAt`, `updatedAt`, `hasPassword`, `memberships` (`{ casinoId, casinoName, role }`, casinos fermés exclus).

`hasPassword` vaut `false` pour un compte créé par 42 : le front s'en sert pour choisir le formulaire de suppression (mot de passe ou non).

#### Administration des utilisateurs

Quatre routes réservées au rôle global `ADMIN` (401 sans session, 403 pour tout autre compte, même `OWNER` d'un casino).

| Méthode | Route | Corps | Réponse |
|---|---|---|---|
| GET | `/api/admin/users?page=&limit=&search=` | – | 200 + `{ items, total, page, limit }` |
| GET | `/api/admin/users/:id` | – | 200 + utilisateur |
| PATCH | `/api/admin/users/:id` | `firstName?`, `lastName?`, `phone?`, `role?`, au moins un des quatre | 200 + utilisateur modifié |
| DELETE | `/api/admin/users/:id` | – | 204 |

Utilisateur (`adminUserSchema`) : `id`, `email`, `pseudo`, `firstName`, `lastName`, `phone` (ou `null`), `birthDate`, `role`, `createdAt`, `updatedAt`, `deletedAt`. Jamais de `passwordHash`.

Un compte supprimé est invisible ici : absent de la liste et du `total`, et 404 sur les trois autres routes, comme un id inconnu. `deletedAt` vaut donc toujours `null` dans ces réponses.

**Liste**

- `page` commence à 1 ; `limit` vaut 20 par défaut, 100 au maximum. Hors limites : 400.
- `search` cherche dans le pseudo **et** l'email, sans tenir compte des majuscules.
- Tri : du compte le plus récent au plus ancien.

**Modification**

| Cas | Réponse |
|---|---|
| Corps vide, champ non modifiable (`email`, `pseudo`, `birthDate`…), rôle inconnu | 400 |
| `null` sur `firstName`, `lastName` ou `role` (`phone: null` supprime le numéro) | 400 |
| Un admin envoie `role` pour son propre compte | 409 `You cannot change your own role.` |

- Un admin ne peut pas changer son propre rôle : il ne peut pas se retirer ses droits par erreur. Il peut modifier ses autres champs.
- Une modification réussie envoie un email en anglais à l'utilisateur modifié (voir [Emails de confirmation](#rgpd)).
- Un changement de rôle s'applique **dès la requête HTTP suivante**, sans reconnexion : `AuthGuard` relit le rôle en base. Les websockets déjà ouvertes sont revérifiées aussi : un ADMIN rétrogradé sort des rooms staff des casinos dont il n'est pas membre (`staff:revoked`), voir [`websockets.md`](websockets.md#issue-7--révocation-terminée).

**Suppression**

Même effacement que `DELETE /api/users/me` (voir [RGPD](#rgpd)) : anonymisation, réservations annulées et remboursées, sessions coupées. Seule différence : pas de mot de passe à confirmer.

| Cas | Réponse |
|---|---|
| Son propre compte | 409 `You cannot delete your own account here.` (passer par `DELETE /api/users/me`) |
| Seul `OWNER` d'un casino ouvert | 409, il faut d'abord nommer un autre `OWNER` |
| Assis à une table (réservation `SEATED`) | 409 `Please finish your session first.` |
| Deux suppressions en même temps qui se gênent | 409 `Please retry` |

#### RGPD

Trois droits du RGPD, sur `/api/users/me` :

| Droit | Route |
|---|---|
| Accès et portabilité | `GET /api/users/me/export` |
| Rectification | `PATCH /api/users/me` |
| Effacement | `DELETE /api/users/me` |

**`PATCH /api/users/me`** (rectification)

- Champs modifiables : `firstName`, `lastName`, `pseudo`, `phone`. Mêmes règles qu'à l'inscription (pseudo mis en minuscules, préfixe `42` refusé…).
- Non modifiables : `email` (identifiant de connexion), `birthDate` (sert à vérifier la majorité), `role`, mot de passe. Les envoyer donne un 400.
- `phone: null` supprime le numéro. `null` sur un autre champ : 400.
- Corps vide : 400. Pseudo déjà pris : 409, et rien n'est modifié. Le pseudo d'un compte supprimé est libre (il a été anonymisé).

**`GET /api/users/me/export`** (accès)

- Renvoie le profil complet (comme `GET /users/me`) + `reservations` : toutes ses réservations, tous statuts, de la plus récente à la plus ancienne, chacune avec son `payment` (ou `null`).
- Schéma : `exportMyProfileCompleteSchema`. Jamais de `passwordHash`, de `deletedAt` ni d'identifiant Stripe.
- Volontairement absents : noms des casinos et des tables des réservations (pas des données personnelles), comptes OAuth.

**`DELETE /api/users/me`** (effacement)

Corps : `{ "password": "..." }`, obligatoire si le compte a un mot de passe (`hasPassword: true`).

| Cas | Réponse |
|---|---|
| Compte avec mot de passe, pas de `password` | 403 `Password required to delete.` |
| Mauvais mot de passe | 403 `Invalid password.` |
| Compte 42 (sans mot de passe), connexion il y a plus de 5 minutes | 403 `Session is too old, please log in again.` |
| Seul `OWNER` d'un casino ouvert | 409 (il faut d'abord nommer un autre `OWNER`). Un casino fermé ne bloque pas |
| Assis à une table en ce moment (réservation `SEATED`) | 409 `Please finish your session first.` |
| Deux suppressions en même temps qui se gênent | 409 `Please retry` |
| OK | 204, cookie de session effacé |

Le délai de 5 minutes (`FRESH_SESSION_SEC`) se lit dans le champ `iat` du JWT : un compte 42 n'a pas de mot de passe à redemander, on exige donc une connexion récente.

Ce qui se passe, dans **une seule transaction** (`Serializable`) :

1. Toutes les réservations `CONFIRMED` passent en `CANCELLED`, y compris celles dont l'heure d'arrivée est passée sans check-in. Les `PENDING_PAYMENT` passent en `EXPIRED`.
2. Les `Membership` et les `OAuthAccount` sont supprimés.
3. Le `User` est anonymisé : les champs marqués `@Anonymize` dans `UsersCreationDto` sont remplacés (pseudo compris), `passwordHash` passe à `null`, `deletedAt` est renseigné.

Les deux 409 (seul `OWNER`, `SEATED`) sont vérifiés avant toute écriture.

Après le commit, l'événement `user.deleted` (ids, plus l'email d'origine lu avant l'anonymisation) déclenche :

- **paiements** : remboursement intégral des réservations annulées (`refundIfOrphan`), annulation des PaymentIntent des réservations expirées. Un échec Stripe est logué et repris par la tâche de rattrapage ;
- **websockets** : toutes les sockets de l'utilisateur sont déconnectées.
- **mail** : l'email de confirmation de suppression (voir plus bas).

Les sessions existantes tombent d'elles-mêmes : `SessionService` refuse tout utilisateur qui a un `deletedAt`.

| Donnée | Après suppression | Pourquoi |
|---|---|---|
| `firstName`, `lastName` | `Deleted`, `User` | Donnée personnelle |
| `email` | `deleted-<id>@example.invalid` | Donnée personnelle ; reste unique, l'adresse d'origine redevient libre |
| `birthDate` | `1900-01-01` | Donnée personnelle |
| `phone` | `null` | Donnée personnelle |
| `passwordHash` | `null` | Aucune connexion possible, même si un contrôle de `deletedAt` manque |
| `pseudo` | `deleted-<id>` | Pour un compte 42, le pseudo est le login 42 : il identifie la personne. L'ancien pseudo redevient libre ; `deleted-<id>` dépasse 20 caractères, aucune inscription ne peut le prendre |
| `OAuthAccount` | supprimé | `providerAccountId` est l'identifiant 42 de la personne. Une nouvelle connexion 42 crée un nouveau compte |
| Réservations, paiements | **gardés** (les `CONFIRMED` annulées et remboursées) | Comptabilité : un `Payment` est conservé 10 ans (Code des obligations art. 958f). Ils ne pointent plus que vers un compte anonyme |
| `Membership` | supprimées | Plus de rôle dans aucun casino |
| Notifications | gardées, inaccessibles | Plus personne ne peut se connecter pour les lire |

**Emails de confirmation**

Chaque opération réussie envoie un email à l'utilisateur (`src/mail/`) :

| Opération | Événement | Langue | Contenu |
|---|---|---|---|
| `GET /users/me/export` | `user.exported` | Celle du site | La date |
| `PATCH /users/me` | `user.updated` | Celle du site | La date et les **noms** des champs changés (jamais les valeurs) |
| `DELETE /users/me` | `user.deleted` | Celle du site | La date ; envoyé à l'adresse d'**avant** l'anonymisation |
| `PATCH /admin/users/:id` | `user.updated-by-admin` | Anglais | La date, « par un administrateur », les **noms** des champs changés, rôle compris |
| `DELETE /admin/users/:id` | `user.deleted` | Anglais | Comme `DELETE /users/me` |

- L'email confirme l'action, il ne transporte **aucune donnée** : pas de valeurs, pas de contenu de l'export, pas de rôle en clair. Chaque texte finit par « si ce n'était pas toi, change ton mot de passe ou contacte le support ».
- **Langue** : le front envoie `Accept-Language: <langue du site>` à chaque appel (`request()` dans `frontend/src/lib/api.ts`). Le décorateur `@RequestLanguage()` (`src/common/request-language.decorator.ts`) le ramène à `fr`, `en` ou `de` : la première langue supportée de l'en-tête, région ignorée (`de-CH` → `de`), sinon `en`. Il ne lève jamais d'erreur. Le contrôleur passe la langue au service, qui la met dans l'événement.
- **Pourquoi l'anglais pour un admin** : la langue n'est pas enregistrée dans le compte, et l'en-tête d'une requête admin donne la langue de l'**admin**, pas celle de l'utilisateur. Un admin qui modifie son propre compte reçoit le même email.
- **Textes** : `src/mail/utils/mail.templates.ts`, un objet par langue (`PACKS`), typé `Record<Language, LanguagePack>` : une langue ou un email manquant ne compile pas. Tutoiement en français, *du* en allemand, comme le front. Date au format de la langue, toujours en heure de Zurich.
- **Ajouter une langue** : l'ajouter à `LANGUAGES` dans `shared/src/languages.ts`, puis écrire son pack (TypeScript liste ce qui manque) et ses noms de champs.
- Une requête refusée (400, 403, 409…) n'envoie rien : l'événement part après le commit.
- L'envoi ne bloque jamais la route : `MailListener` attrape toute erreur SMTP et logue seulement `userId` et le code d'erreur, jamais l'adresse.
- En local, les emails partent vers **Mailpit** (service `mailpit` du `docker-compose.yml`), qui les garde sans les envoyer : interface sur http://localhost:8025.
- Variables (`.env`, voir `.env.example`) : `SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM`. Si l'une manque, le backend **refuse de démarrer** (`mail.config.ts`). Dans Docker, `SMTP_HOST=mailpit` et `SMTP_PORT=1025` sont fixés par le compose.

### Casinos

Casinos et membres (TSK-43, TSK-88). Seule la suppression d'un casino est détaillée ici, sous le tableau.

| Méthode | Route | Accès | Réponse |
|---|---|---|---|
| POST | `/api/casinos` | `ADMIN` (rôle global) | 201 + casino créé |
| GET | `/api/casinos?page=&limit=` | Privé | Casinos actifs, paginés |
| GET | `/api/casinos/:casinoId` | Privé | Un casino actif |
| PATCH | `/api/casinos/:casinoId` | `OWNER` | Casino modifié |
| DELETE | `/api/casinos/:casinoId` | `ADMIN` (rôle global) | 204 (suppression logique) |
| GET | `/api/casinos/:casinoId/members?page=&limit=` | `FLOOR` | Membres du casino, paginés |
| POST | `/api/casinos/:casinoId/members` | `OWNER` | 201 + membre ajouté |
| PATCH | `/api/casinos/:casinoId/members/:pseudo` | `ADMIN` (rôle global) | Rôle du membre modifié |
| DELETE | `/api/casinos/:casinoId/members/:pseudo` | `OWNER` | 204 |

**Suppression d'un casino**

- Le casino et ses tables reçoivent un `deletedAt`. Réservations passées, paiements et membres restent en base.
- **409** si une place est occupée (walk-in compris) ou s'il reste une réservation active (`PENDING_PAYMENT`, `CONFIRMED`, `SEATED`). Rien n'est annulé automatiquement : il faut d'abord traiter ces réservations.
- **404** si le casino est inconnu ou déjà supprimé.
- **Le nom et l'adresse restent pris** : les deux colonnes sont uniques en base, casinos supprimés compris. Recréer un casino avec le même nom ou la même adresse donne un 409.

### Tables

Toutes les routes sont sous `/api/casinos/:casinoId/tables` (noté `…/tables` ci-dessous). Le casino vient **toujours de l'URL**, jamais du corps.

| Méthode | Route | Accès | Corps | Réponse |
|---|---|---|---|---|
| GET | `…/tables` | Privé | – | `Table[]` du casino, triées par nom |
| GET | `…/tables/:id` | Privé | – | `Table` |
| POST | `…/tables` | `OWNER` | `name`, `variant`, `smallBlind`, `bigBlind`, `maxSeats` | 201 + `Table`, avec ses places `1..maxSeats` en `FREE` |
| PUT | `…/tables/:id` | `OWNER` | Les mêmes 5 champs, **tous obligatoires** | `Table` (configuration remplacée) |
| DELETE | `…/tables/:id` | `OWNER` | – | 204 (suppression logique : la table reçoit un `deletedAt`) |
| PATCH | `…/tables/:id/state` | `FLOOR` | `status?` (`OPEN` / `PAUSED`), `moneyOnTable?`, au moins un des deux | `Table` |
| PATCH | `…/tables/:id/seats/:seatNumber` | `FLOOR` | `status` (`FREE` / `OCCUPIED`) | `Table` entière (walk-in) |

Règles communes :
- **Autre casino** : une table qui existe mais appartient à un autre casino renvoie **404**, comme une table inconnue ou supprimée.
- **Casino supprimé** : ses tables ne sont plus visibles (`GET …/tables` renvoie `[]`, `GET …/tables/:id` renvoie 404).
- **Champs en trop** : tout champ hors de la liste renvoie 400 (par exemple `casinoId` dans le corps, ou `name` sur `/state`).
- `name` : obligatoire, 50 caractères max, espaces retirés au début et à la fin (un nom fait seulement d'espaces renvoie 400).
- `variant` vaut `TEXAS_HOLDEM` ou `OMAHA`.
- `smallBlind` et `bigBlind` sont des entiers de 1 à 6000 (`MAX_BLIND`, `shared/src/payments.ts`, même limite que le formulaire du front), et `bigBlind` doit être ≥ `smallBlind` (sinon 400). Avec un buy-in max de 150 big blinds, 6000 garde le plus gros paiement (900 000 CHF) sous la limite Stripe de 999 999,99 par paiement.
- `maxSeats` va de 2 à 10, et 8 au maximum en `OMAHA` (sinon 400).
- `moneyOnTable` est un entier de 0 à 2 147 483 647 (limite d'un `Int` Postgres, sinon 400). Le modifier met à jour `moneyUpdatedAt`.

Règles de `PUT …/tables/:id` (changement de `maxSeats`) :
- **En hausse** : les places manquantes sont créées (ou réactivées si elles avaient été supprimées).
- **En baisse** : les dernières places sont supprimées logiquement. **409** si l'une d'elles est `OCCUPIED` ou a une réservation active (`PENDING_PAYMENT`, `CONFIRMED`, `SEATED`) pour la journée casino en cours ou une suivante.
- **Concurrence** : le changement de `maxSeats` est un update conditionnel sur l'ancienne valeur. Si un autre `PUT` l'a modifiée entre-temps, la requête reçoit **409** et rien n'est changé.
- **Réservation en même temps** : les places retirées sont verrouillées (`SELECT … FOR UPDATE`), comme la place d'une réservation en cours de création. Le second arrivé attend le commit du premier, puis voit son résultat : 409 côté `PUT`, ou 400 côté réservation.

Règles de `DELETE …/tables/:id` :
- **409** si une place est `OCCUPIED` (un walk-in, sans réservation).
- **409** s'il reste une réservation active sur la table pour la journée casino en cours ou une suivante. Les réservations d'une journée passée ne bloquent pas.
- **Réservation en même temps** : même verrou sur toutes les places de la table. Une réservation créée pendant la suppression fait échouer le `DELETE` (409), ou échoue elle-même (400) si la suppression a commité avant.

Règles de `PATCH …/seats/:seatNumber` (walk-in, joueur sans réservation) :
- **Place inconnue ou supprimée** : 404. `seatNumber` non entier : 400.
- **`FREE`** : 409 si une réservation `SEATED` occupe la place. Il faut passer par `leave`. La place est écrite avant le contrôle : si un check-in est en cours, le walk-in attend son commit, le voit, et reçoit 409.
- **`OCCUPIED`** : 409 si la table est `PAUSED`, ou si la place a une réservation `CONFIRMED` ou `PENDING_PAYMENT` qui arrive dans les 2 heures, ou dont l'arrivée est passée de moins de 30 minutes (`WALK_IN_GUARD_MS`, `WALK_IN_LATE_MS`).
- Remettre le même statut n'est pas une erreur (idempotent).

Schéma de réponse `Table` (`shared/src/tables.ts`) : `id`, `casinoId`, `name`, `variant`, `smallBlind`, `bigBlind`, `maxSeats`, `status`, `moneyOnTable`, et `seats` (tableau de `{ id, seatNumber, status }`, où `status` vaut `FREE` ou `OCCUPIED`).

### Réservations

| Méthode | Route | Accès | Corps | Réponse | État |
|---|---|---|---|---|---|
| POST | `/api/reservations` | Privé | `seatId`, `arrivalAt` | 201 + `Reservation` (statut `PENDING_PAYMENT`) | Existe |
| GET | `/api/reservations` | Privé | – | `Reservation[]` du joueur connecté | Existe |
| GET | `/api/reservations/:id` | Privé | – | `Reservation`, 404 si elle appartient à un autre joueur | Prévu |
| DELETE | `/api/reservations/:id` | Privé | – | 200 + `Reservation` annulée (statut `CANCELLED`, `cancelledAt` rempli) | Existe |

**Rôle** : toutes les routes de réservation sont limitées au rôle `USER` (`@Roles(Role.USER)` sur le contrôleur). Un compte `ADMIN` ne joue pas et reçoit 403.

Règles de `POST /api/reservations` :
- **Date d'arrivée** : `arrivalAt` doit être dans le futur et dans les 7 jours (sinon 400).
- **Fermeture** : les casinos sont fermés de 5h à 8h, heure de Paris. Une arrivée dans ce créneau renvoie 400.
- **Journée casino** : elle va de 8h à 5h le lendemain. Une arrivée à 2h du matin compte donc pour la veille.
- **Une seule réservation active** (`PENDING_PAYMENT`, `CONFIRMED` ou `SEATED`) par place et par journée casino, et une seule par joueur et par journée casino. Sinon 409.
- **Arrivée le jour même** : la table doit être `OPEN` et la place `FREE`, sinon 409. Pour un autre jour, l'état actuel de la table ou de la place ne compte pas.
- **Place introuvable** : une place inconnue ou supprimée renvoie 400.

Règles de `GET /api/reservations` :
- **Uniquement ses réservations** : le joueur est identifié par son cookie de session. Un `userId` passé dans l'URL est ignoré.
- **Toutes les réservations**, y compris les annulées ou expirées (historique). Le front filtre selon `status` s'il ne veut que les actives.
- **Ordre** : par `arrivalAt` décroissant, l'arrivée la plus lointaine en premier.
- Un joueur sans réservation reçoit `[]`.

Règles de `DELETE /api/reservations/:id` :
- **Pas de suppression** : la réservation reste en base, avec le statut `CANCELLED` et la date d'annulation dans `cancelledAt`. Elle reste visible dans `GET /api/reservations`.
- **Ses propres réservations seulement** : la réservation d'un autre joueur renvoie 404, comme un id inconnu, pour ne pas révéler qu'elle existe.
- **Statut** : seule une réservation `CONFIRMED` peut être annulée. Pour tout autre statut, y compris `PENDING_PAYMENT` (qui expire seule si le paiement n'aboutit pas), la route renvoie 409.
- **Délai** : l'annulation est refusée (409) dès que l'heure d'arrivée est atteinte.
- **Place libérée** : une fois la réservation annulée, la place est de nouveau réservable pour cette journée casino, par n'importe quel joueur.
- **Remboursement intégral** : le buy-in payé est remboursé juste après l'annulation (voir [Paiements](#paiements)). Si Stripe ne répond pas, l'annulation réussit quand même et le remboursement est repris par la tâche de rattrapage, dans les 5 minutes.
- Si la réservation change de statut pendant la requête (par exemple le joueur est marqué arrivé), la route renvoie 409 au lieu d'annuler.

| Code | Message (`message`) |
|---|---|
| 400 | `Validation failed (uuid is expected)` : l'id n'est pas un UUID |
| 404 | `Reservation not found` |
| 409 | `Only a confirmed reservation can be cancelled` |
| 409 | `The arrival time has passed` |
| 409 | `The reservation changed and can no longer be cancelled` |

Expiration des réservations non payées (aucune route, tâche planifiée) :
- **Délai** : une réservation `PENDING_PAYMENT` doit être payée dans les **15 minutes** qui suivent sa création (`createdAt`).
- **Passage en `EXPIRED`** : une tâche planifiée tourne **toutes les minutes** et passe en `EXPIRED` les réservations dont le délai est dépassé. Une réservation peut donc rester en `PENDING_PAYMENT` jusqu'à une minute après la fin du délai.
- **Paiement bloqué** : le PaymentIntent encore ouvert de la réservation est annulé chez Stripe et le `Payment` passe en `FAILED`. Si le joueur réussit quand même à payer au même moment, le webhook le rembourse.
- **Place et joueur libérés** : une réservation `EXPIRED` n'est plus active. La place redevient réservable pour cette journée casino, et le joueur peut de nouveau réserver ce jour-là.
- **Historique** : la réservation n'est pas supprimée, elle reste visible dans `GET /api/reservations` avec le statut `EXPIRED`.
- Côté code : `ReservationsService.expirePendingPayments()` (délai `PAYMENT_DELAY_MS`), appelée par `ReservationsScheduler` (`backend/src/reservations/utils/reservations.scheduler.ts`).
- **En test** : `SCHEDULER_DISABLED=true` (posé par `backend/test/setup-env.ts`) coupe les tâches planifiées dans les process Jest. Le cron du conteneur backend, lui, tourne toujours sur la même base, d'où les tests d'intégration qui ne comptent pas les lignes expirées.

Schéma de réponse `Reservation` (`shared/src/reservations.ts`) : `id`, `userId`, `seatId`, `status`, `arrivalAt`, `createdAt`, `updatedAt`, `seatedAt`, `leftAt`, `cancelledAt` (les trois derniers peuvent valoir `null`).

Statuts possibles : `PENDING_PAYMENT`, `CONFIRMED`, `SEATED`, `COMPLETED`, `CANCELLED`, `NO_SHOW`, `EXPIRED`.

### Réservations côté casino (floor)

Routes du personnel du casino, sous `/api/casinos/:casinoId/reservations` (noté `…/reservations`).

| Méthode | Route | Accès | Corps | Réponse |
|---|---|---|---|---|
| GET | `…/reservations?day=YYYY-MM-DD` | `FLOOR` | – | `FloorReservation[]` de la journée casino |
| POST | `…/reservations/:id/seat` | `FLOOR` | – | 200 + `Reservation` (`SEATED`, `seatedAt` rempli) |
| POST | `…/reservations/:id/leave` | `FLOOR` | – | 200 + `Reservation` (`COMPLETED`, `leftAt` rempli) |
| POST | `…/reservations/:id/no-show` | `FLOOR` | – | 200 + `Reservation` (`NO_SHOW`) |

Règles de la liste floor (`GET`) :
- **Journée** : `day` est une journée casino (8h à 5h le lendemain, heure de Paris). Sans `day`, la journée casino en cours. Un format invalide (`2030-13-01`, `12-03-2030`…) ou un autre paramètre renvoie 400.
- **Actives seulement** : `PENDING_PAYMENT`, `CONFIRMED` et `SEATED`, triées par `arrivalAt` croissant. Seulement celles des tables de ce casino.
- **Réponse** (`floorReservationSchema`, `shared/src/reservations.ts`) : les champs de `Reservation`, plus `seat: { seatNumber, table: { id, name } }` et `user: { pseudo }`. Ni email ni nom du joueur.

Règles des transitions (`seat`, `leave`, `no-show`) :

| Route | Statut attendu | Autres conditions (sinon 409) | Effet sur la place |
|---|---|---|---|
| `seat` | `CONFIRMED` (un `PENDING_PAYMENT` non payé donne 409) | Journée casino de `arrivalAt` = journée en cours, table `OPEN` (pas `PAUSED`), place `FREE` | `OCCUPIED` |
| `leave` | `SEATED` | – | `FREE` |
| `no-show` | `CONFIRMED` | `arrivalAt` atteint (pas de limite : une réservation de la veille peut encore être marquée) | inchangée |

- **Réservation d'un autre casino** ou inconnue : 404. `:id` qui n'est pas un UUID : 400.
- **Concurrence** : chaque transition fait un `update` conditionnel sur le statut attendu, dans la même transaction que la place. Si une autre requête est passée avant (deux check-in en même temps, par exemple), la seconde reçoit 409 et rien n'est modifié.
- **Réponse** : le `reservationSchema` simple, sans `seat` ni `user`.

Tâches planifiées (`ReservationsScheduler`, `backend/src/reservations/utils/reservations.scheduler.ts`) :

| Tâche | Quand | Effet |
|---|---|---|
| Paiement expiré | Toutes les minutes | `PENDING_PAYMENT` créée il y a plus de 15 min → `EXPIRED` (voir plus haut) |
| No-show automatique | Toutes les minutes | `CONFIRMED` dont `arrivalAt` est dépassé de plus de 30 min (`NO_SHOW_DELAY_MS`) → `NO_SHOW`. La place ne change pas |
| Fermeture du casino | Chaque jour à 5h, heure de Paris | Toutes les `SEATED` → `COMPLETED` (`leftAt` = heure de fermeture), et **toutes** les places `OCCUPIED` → `FREE`, walk-ins compris, dans tous les casinos |

Deux autres tâches sont côté paiements (`PaymentsScheduler`, `backend/src/payments/utils/payments.scheduler.ts`) :

| Tâche | Quand | Effet |
|---|---|---|
| Rattrapage des remboursements | Toutes les 5 minutes | Rembourse les paiements `SUCCEEDED` sans remboursement dont la réservation est `EXPIRED`, `CANCELLED` ou `NO_SHOW` (no-show, ou remboursement qui avait échoué) |
| Rattrapage des intents ouverts | Toutes les 5 minutes | Annule chez Stripe le PaymentIntent des paiements encore `PENDING` dont la réservation est `EXPIRED` (annulation qui avait échoué à l'expiration) |

Toutes ces tâches sont coupées en test par `SCHEDULER_DISABLED=true`.

### Paiements

Fonctionnement complet, configuration et tests : [`docs/payments.md`](payments.md). Montants en **centimes de CHF** (`Int`).

| Méthode | Route | Accès | Corps | Réponse |
|---|---|---|---|---|
| POST | `/api/reservations/:id/payment` | `USER`, propriétaire | `{ amount }` | 201 + `{ clientSecret, amount, expiresAt, currency }` |
| POST | `/api/payments/webhook` | Public (signature Stripe) | Événement Stripe brut | 200 (corps vide) |
| GET | `/api/payments/me` | `USER` | – | `MyPayment[]` du joueur connecté |
| GET | `/api/casinos/:casinoId/payments?status=&from=&to=` | `FLOOR` | – | `{ items: CasinoPayment[], totals: { collected, refunded } }` |

**Rôle** : `POST /api/reservations/:id/payment` et `GET /api/payments/me` sont limitées au rôle `USER` (`@Roles(Role.USER)`). Un compte `ADMIN` ne joue pas et reçoit 403.

Règles de `POST /api/reservations/:id/payment` :
- **Montant** : entier de 50 à 150 big blinds de la table, par pas de 5 big blinds, en centimes (`buyInLimits(bigBlind)`, `shared/src/payments.ts`). Sinon 400.
- **Réservation** : elle doit appartenir au joueur (sinon 404) et être `PENDING_PAYMENT` dans son délai de 15 minutes (sinon 409).
- **Un seul paiement par réservation** : un nouvel appel avec un autre montant met à jour le même PaymentIntent. 409 si la réservation est déjà payée, ou si le paiement est en cours de traitement chez Stripe (le webhook n'est pas encore arrivé).
- **`clientSecret`** : à passer à Stripe Elements (`stripe.confirmPayment`) côté front. `expiresAt` est la fin du délai de 15 minutes, pour le compte à rebours.
- **Le front ne confirme rien** : la réservation passe en `CONFIRMED` quand le webhook reçoit `payment_intent.succeeded`. Après le paiement, le front relit `GET /api/reservations` (le passage peut prendre une ou deux secondes).

Règles de `POST /api/payments/webhook` :
- **Appelée par Stripe**, jamais par le front. Pas de cookie : l'authenticité vient de l'en-tête `Stripe-Signature`, vérifié sur le body brut. 400 s'il manque ou ne correspond pas.
- **Hors limite de requêtes** (`@SkipThrottle()`) : tous les événements arrivent de la même IP.
- **Rejouable** : un même événement reçu deux fois ne change rien. Événements traités et effets : voir [`docs/payments.md`](payments.md#événements-traités-par-le-webhook).

Règles de `GET /api/payments/me` :
- Tous les paiements du joueur, du plus récent au plus ancien, avec `reservation: { id, arrivalAt, status, seat: { seatNumber, table: { id, name, casino: { id, name } } } }` (`myPaymentSchema`).
- Ni id Stripe ni `clientSecret` dans la réponse.

Règles de `GET /api/casinos/:casinoId/payments` :
- **Accès** : `FLOOR` ou `OWNER` du casino, ou admin. Le staff d'un autre casino et un simple joueur reçoivent **404** (le guard ne révèle pas l'existence du casino).
- **Filtres** (facultatifs) : `status` (`PENDING`, `SUCCEEDED`, `FAILED`, `REFUNDED`), `from` et `to` au format `YYYY-MM-DD`, bornes incluses, sur la date de création du paiement, en journées casino (de 5h à 5h, heure de Paris), comme la liste floor des réservations. 400 si un filtre est invalide ou si `from` est après `to`.
- **Totaux** sur la même sélection que la liste : `collected` = somme des paiements encaissés (`SUCCEEDED` et `REFUNDED`), `refunded` = somme des `REFUNDED`, plus les `SUCCEEDED` dont le remboursement est déjà envoyé à Stripe (`stripeRefundId` rempli) mais pas encore confirmé par `charge.refunded`. Le net encaissé est `collected - refunded`.
- Chaque paiement porte `reservation: { id, arrivalAt, status, user: { pseudo }, seat: { seatNumber, table: { id, name } } }` (`casinoPaymentSchema`). Ni email ni nom du joueur.

| Code | Message (`message`) |
|---|---|
| 400 | `Invalid buy-in amount for this table` |
| 400 | `Missing Stripe signature` / `Invalid Stripe signature` (webhook) |
| 400 | `` `from` must be before or equal to `to` `` |
| 404 | `Reservation not found` |
| 409 | `The reservation is not awaiting payment` |
| 409 | `The payment window has expired` |
| 409 | `This reservation is already paid` |
| 409 | `A payment is already in progress for this reservation` (deux créations simultanées) |
| 409 | `This payment can no longer be changed` (montant changé alors que Stripe a déjà encaissé ou annulé) |

### Statistiques (dashboard casino)

Montants en **centimes de CHF** (`Int`), comme les paiements. Contrat : `casinoStatsSchema` dans [`shared/src/stats.ts`](../shared/src/stats.ts).

| Méthode | Route | Accès | Corps | Réponse |
|---|---|---|---|---|
| GET | `/api/casinos/:casinoId/stats?from=&to=&tableId=` | `FLOOR` | – | `CasinoStats` : `{ totals, byDay, byTable, byStatus }` |
| GET | `/api/casinos/:casinoId/stats/export?from=&to=&tableId=` | `FLOOR` | – | Fichier CSV, une ligne par jour |

Règles communes aux deux routes :
- **Accès** : `FLOOR` ou `OWNER` du casino, ou admin. Le staff d'un autre casino et un simple joueur reçoivent **404**, comme pour les paiements du casino.
- **Période** : `from` et `to` au format `YYYY-MM-DD`, bornes incluses, en journées casino (de 5h à 5h, heure de Paris). Une arrivée à 2h du matin compte pour la journée de la veille. Sans `to` : la journée casino en cours. Sans `from` : 30 jours se terminant à `to`. 92 jours au plus. 400 si une date est invalide, si `from` est après `to` ou si la période dépasse 92 jours.
- **`tableId`** (facultatif) : limite les chiffres à une table du casino. 404 si la table n'est pas dans ce casino. Une table supprimée reste filtrable : ses anciennes réservations comptent toujours.
- **Deux dates différentes** : une réservation est rangée selon son heure d'arrivée (`arrivalAt`), un paiement selon sa date de création (`createdAt`), comme `GET /api/casinos/:casinoId/payments`. Sur une même période, les montants sont donc égaux à ceux de cette route.

Contenu de `GET /api/casinos/:casinoId/stats` :
- **`totals`** :
  - `reservations` : réservations de la période, sans `PENDING_PAYMENT` ni `EXPIRED` (jamais devenues de vraies réservations) ;
  - `collected`, `refunded` : même calcul que les totaux de `GET /api/casinos/:casinoId/payments` ; `net` = `collected - refunded` ;
  - `noShowRate` : `NO_SHOW / (SEATED + COMPLETED + NO_SHOW)`, entre 0 et 1, 0 s'il n'y a aucune réservation résolue. Les annulations n'entrent pas dans le calcul.
- **`byDay`** : une entrée par journée casino de la période, **jours vides compris** (à 0), du plus ancien au plus récent : `{ day, reservations, collected, refunded }`. La somme de `byDay` est égale à `totals`.
- **`byTable`** : une entrée par table qui a, sur la période, au moins une réservation comptée dans `totals` ou un paiement (même échoué) : `{ tableId, name, reservations, net }`. Une table sans activité n'apparaît pas.
- **`byStatus`** : nombre de réservations par statut, **tous les statuts** (y compris `PENDING_PAYMENT` et `EXPIRED`), sans les statuts à 0 : `{ status, count }`.

Contenu de `GET /api/casinos/:casinoId/stats/export` :
- `Content-Type: text/csv; charset=utf-8`, téléchargé sous le nom `stats_<from>_<to>.csv`.
- En-tête `day,reservations,collected,refunded`, puis les lignes de `byDay` (mêmes chiffres que le JSON), séparées par `\r\n`. Montants en centimes.

Temps réel : quand une réservation ou un paiement du casino change, la room staff reçoit `stats:changed { casinoId }` (voir [`docs/websockets.md`](websockets.md)). Le front relit alors la route.

| Code | Message (`message`) |
|---|---|
| 400 | `"from" must be before or equal to "to"` |
| 400 | `Period cannot exceed 92 days` |
| 404 | `Table not found` (`tableId` hors de ce casino) |

### Cycle de vie d'une réservation

```mermaid
stateDiagram-v2
    [*] --> PENDING_PAYMENT: POST /api/reservations (joueur)
    PENDING_PAYMENT --> CONFIRMED: webhook payment_intent.succeeded
    PENDING_PAYMENT --> EXPIRED: cron, 15 min sans paiement<br/>(PaymentIntent annulé)
    CONFIRMED --> CANCELLED: DELETE /api/reservations/:id (joueur, avant arrivalAt)<br/>buy-in remboursé
    CONFIRMED --> SEATED: POST …/seat (floor, le jour même)
    CONFIRMED --> NO_SHOW: POST …/no-show (floor, après arrivalAt)<br/>ou cron, arrivalAt + 30 min<br/>buy-in remboursé (rattrapage, 5 min)
    SEATED --> COMPLETED: POST …/leave (floor)<br/>ou cron de fermeture à 5h
    EXPIRED --> [*]
    CANCELLED --> [*]
    NO_SHOW --> [*]
    COMPLETED --> [*]
```

Un paiement qui arrive sur une réservation déjà `EXPIRED` est remboursé automatiquement : elle reste `EXPIRED`. Les statuts `SEATED` et `COMPLETED` ne sont jamais remboursés (jetons remis, l'échange se fait en caisse).

Seuls `PENDING_PAYMENT`, `CONFIRMED` et `SEATED` sont **actifs** : ils bloquent la place et le joueur pour la journée casino. Les autres statuts sont définitifs et restent dans l'historique du joueur.

État d'une place (`SeatStatus`) : `FREE` ↔ `OCCUPIED`, changé par `seat` / `leave`, par le walk-in (`PATCH …/seats/:seatNumber`) et par le cron de fermeture.

## 6. Ajouter une route

1. Écrire la route dans le contrôleur du domaine (`backend/src/<domaine>/<domaine>.controller.ts`).
2. **Déclarer un schéma de réponse** avec `@SerializeOptions({ schema })`. Sans ça, la route renvoie 500 (`missingResponseSchema` dans `backend/src/common/`). Si le front doit aussi connaître ce schéma, il va dans `shared/` (voir [`docs/shared.md`](shared.md)). Les dates s'y écrivent avec `isoDate` : elles sortent en chaîne ISO.
3. **Valider le corps** avec un DTO `class-validator` dans `dto/`.
4. Ajouter `@Public()` **seulement** si la route doit être accessible sans connexion.
5. Ajouter `@Throttle(...)` si la route est sensible (login, envoi d'emails…).
6. Mettre à jour ce document.
