# Vault : le coffre à secrets

Ce document explique comment Vault est installé, initialisé et descellé, comment les secrets y sont rangés, comment chaque service s'identifie, et comment vérifier que tout fonctionne.

Les secrets sont maintenant rangés dans Vault, mais aucun service ne le lit encore : ils utilisent toujours le `.env` (voir [Limites et suite](#limites-et-suite)).

Toutes les commandes se lancent à la racine du projet.

## Vue d'ensemble

```mermaid
flowchart LR
    human((humain)) -->|make vault-secrets<br/>rôle admin| init
    init[vault-init<br/>initialise, configure,<br/>génère, redescelle] -->|HTTP :8200| vault[vault<br/>mode serveur]
    vault --> data[(vault-data<br/>données chiffrées)]
    init --> key[(key-vault<br/>clé de descellement<br/>+ fichier témoin)]
    init --> approle[(approle-*<br/>role_id + secret_id<br/>un volume par rôle)]
    approle -.->|ticket suivant| svc[services]
```

- **vault** est le serveur, en mode serveur (pas en mode dev). Il range ses données, chiffrées, dans le volume `vault-data` (stockage `raft`). Aucun port n'est publié : les conteneurs le joignent sur `http://vault:8200`. L'interface web est activée (`ui = true`). Avec Docker rootless ou Docker Desktop, elle est injoignable depuis la machine. Avec Docker rootful sous Linux, la machine peut joindre directement l'adresse IP du conteneur.
- **vault-init** est un petit conteneur, avec la même image. Il lance `scripts/vault/vault-init.sh`. Au premier lancement, il initialise et configure Vault, puis génère les secrets internes. Ensuite, il reste allumé et redescelle Vault si besoin. `make vault-secrets` tourne aussi dans ce conteneur.

**Scellé ou descellé ?** Au démarrage, Vault est scellé : il a ses données, mais pas la clé pour les déchiffrer. Le descellement lui donne cette clé, qu'il garde en mémoire. Chaque redémarrage du conteneur `vault` le rescelle.

| Volume | Monté par | Contenu |
|---|---|---|
| `vault-data` | `vault`, sur `/vault/file` | Les données de Vault, chiffrées |
| `key-vault` | `vault-init`, sur `/vault/file` | La clé de descellement (`.key_unseal`) et le fichier témoin (`cookie_file`) |
| `approle-<service>` (7 volumes) | `vault-init`, sur `/vault/approle/<service>` | Le `role_id` et le `secret_id` du service. Au ticket suivant, chaque volume sera aussi monté dans son service. |
| `approle-admin` | `vault-init` seulement, sur `/vault/approle/admin` | Le `role_id` et le `secret_id` du rôle `admin` |

## Les fichiers

| Fichier | Rôle |
|---|---|
| `infra/vault/config.hcl` | Configuration du serveur : stockage `raft`, écoute HTTP sur le port 8200, `disable_mlock` |
| `scripts/vault/vault-init.sh` | Initialisation, descellement, KV, policies, AppRole, génération des secrets internes |
| `scripts/vault/vault-secrets.sh` | Saisie des secrets externes, lancé par `make vault-secrets` |
| `infra/vault/policies/*.hcl` | Une policy par rôle : une par service, plus `admin` |
| `docker-compose.yml` (services `vault` et `vault-init`) | Les deux services et leurs volumes |
| `.env.example` | Indique le chemin Vault de chaque secret |

## Démarrage

### Premier lancement

`vault operator init -status` renvoie `2` (pas initialisé). Le script fait alors, dans cet ordre :

1. Suppression d'un éventuel ancien fichier témoin, reste d'une installation précédente. Exemple : `vault-data` a été effacé, mais pas `key-vault`. Sans ça, si la nouvelle configuration échouait, l'ancien témoin ferait croire qu'elle a réussi.
2. `vault operator init` avec 1 clé et un seuil de 1. La sortie est gardée dans une variable : la clé et le root token n'apparaissent jamais dans les logs.
3. La clé est écrite **tout de suite** dans `key-vault`, en `600` (grâce à `umask 077`). Si le script plante plus loin, la clé n'est pas perdue.
4. Premier descellement.
5. Attente que Vault soit **actif** : le script interroge `/v1/sys/health` chaque seconde, jusqu'à recevoir `200`, pendant 15 s au plus.
6. Activation du KV v2 sur `secret/`.
7. Activation d'AppRole.
8. Pour chaque fichier de `infra/vault/policies/` : la policy, le rôle AppRole du même nom, puis le `role_id` et le `secret_id`, écrits dans le volume `approle-<nom>`.
9. Génération des secrets internes, écrits directement dans Vault (voir [Les secrets](#les-secrets)).
10. Révocation du root token.
11. Écriture du fichier témoin `cookie_file` dans `key-vault`. Il prouve que la configuration est allée jusqu'au bout.

Chaque étape est vérifiée : si l'une échoue, le script s'arrête avec un message qui dit laquelle.

**Pourquoi attendre après le descellement ?** Le stockage `raft` est prévu pour plusieurs serveurs Vault, qui forment un cluster. Un seul serveur, le leader, est actif : lui seul accepte les écritures. Les autres sont en standby. Le leader est choisi par un vote. Ici, le cluster n'a qu'un nœud. Après le descellement, il démarre en standby, vote pour lui-même, et devient actif au bout d'une seconde environ. Une écriture pendant cette seconde échoue (voir [Pièges connus](#pièges-connus)). Un `sleep` fixe parierait sur cette durée : la boucle attend juste ce qu'il faut.

| Code de `/v1/sys/health` | Sens |
|---|---|
| 200 | Initialisé, descellé et actif |
| 429 | Descellé, mais en standby |
| 501 | Pas initialisé |
| 503 | Scellé |

### Lancements suivants

`vault operator init -status` renvoie `0` (déjà initialisé). Le script vérifie seulement que le fichier témoin existe :

- s'il existe, il passe directement à la boucle de descellement ;
- s'il manque, une initialisation précédente s'est arrêtée en route. Vault est initialisé mais pas configuré, et le root token est perdu. Le script s'arrête avec `Error: vault init failed, see docs/vault.md 'Repartir de zero'` (voir [Pièges connus](#pièges-connus)).

### La boucle de descellement

Toutes les 10 s, `vault-init` lance `vault status`. S'il renvoie `2` (scellé), il descelle Vault avec la clé du fichier.

| Code de `vault status` | Sens |
|---|---|
| 0 | Descellé |
| 1 | Erreur (Vault injoignable) |
| 2 | Scellé |

### Ordre de démarrage

`vault-init` attend que `vault` soit **démarré** (`service_started`), pas **healthy**. Le healthcheck de `vault` interroge `/v1/sys/health`, qui ne répond `200` qu'une fois Vault initialisé, descellé et actif. Or c'est `vault-init` qui l'initialise et le descelle : attendre `service_healthy` bloquerait tout.

`make` lance `docker compose up --wait`, qui attend que `vault` soit healthy. Quand `make` se termine sans erreur, Vault est donc descellé et actif.

**Le délai.** Le healthcheck a un `start_period` de 30 s : pendant ce temps, ses échecs ne comptent pas. Ensuite, 10 échecs de suite, à 5 s d'intervalle, rendent `vault` unhealthy. Vault a donc environ 80 s pour s'initialiser, se desceller et devenir actif. Ce délai ne ralentit pas un démarrage normal : le healthcheck tourne aussi pendant le `start_period`, et un premier succès rend `vault` healthy tout de suite.

**Si le délai est dépassé**, `make` s'arrête avec `container transcendence-vault-1 is unhealthy`. Les autres conteneurs tournent quand même : seul `make` échoue. Regarder `docker compose logs vault-init`. On garde `vault` dans le `--wait` exprès : si la configuration plante, `make` le signale tout de suite au lieu de réussir en silence.

## Les secrets

Il y a deux sortes de secrets :

- **Les secrets internes** ne servent qu'entre nos services. Personne n'a besoin de les connaître : `vault-init` les génère au premier lancement.
- **Les secrets externes** viennent de l'extérieur (Stripe, intra 42), ou sont choisis par un humain (le mot de passe Grafana, qu'il tape pour se connecter). On les saisit avec `make vault-secrets`.

| Chemin | Clés | Origine |
|---|---|---|
| `secret/db` | `POSTGRES_PASSWORD` | Généré par `vault-init` |
| `secret/backup` | `BACKUP_DB_PASSWORD` | Généré par `vault-init` |
| `secret/metrics-db` | `METRICS_DB_PASSWORD` | Généré par `vault-init` |
| `secret/backend` | `JWT_SECRET`, `OAUTH_PENDING_SECRET` | Généré par `vault-init` |
| `secret/backend` | `FORTY_TWO_SECRET`, `STRIPE_WEBHOOK_SECRET` | Saisi avec `make vault-secrets` |
| `secret/stripe` | `STRIPE_SECRET_KEY` | Saisi avec `make vault-secrets` |
| `secret/grafana` | `GRAFANA_ADMIN_PASSWORD` | Saisi avec `make vault-secrets` |

Le reste du `.env` (`POSTGRES_USER`, les URL, `FORTY_TWO_UID`, la clé publique Stripe…) est de la configuration, pas un secret. Il reste dans le `.env`.

### La génération

```sh
gen() { head -c 32 /dev/urandom | base64 | tr -d '/+=\n'; }
```

- `head -c 32 /dev/urandom` : 32 octets aléatoires (256 bits), fournis par le noyau.
- `base64` : les transforme en texte.
- `tr -d '/+=\n'` : enlève les caractères qui posent problème dans une URL comme `DATABASE_URL`, et le retour à la ligne. Il reste environ 42 caractères.

### `make vault-secrets`

```bash
make vault-secrets
```

Le script demande les 4 secrets externes, un par un. Ce qu'on tape ne s'affiche pas. Il se connecte ensuite avec le rôle `admin`, écrit les secrets, puis révoque son token.

À lancer :

- une fois, après le premier lancement ;
- de nouveau si une clé change ;
- de nouveau après être [reparti de zéro](#repartir-de-zéro).

`make` ne le lance pas : le démarrage reste une seule commande, sans saisie.

- **Saisie masquée** : la fonction `ask()` coupe l'écho du terminal (`stty -echo`) pendant la saisie. La question s'affiche sur la sortie d'erreur, car la sortie standard est capturée par `$(ask ...)`.
- **Valeur vide refusée** : le script s'arrête avant de se connecter, donc avant d'écrire quoi que ce soit.
- **Espaces gardés** : `IFS= read -r` lit la valeur telle quelle. Sans `IFS=`, `read` supprimerait les espaces en début et en fin de valeur.
- **Pas de `@` en tête du mot de passe Grafana** : la CLI de Vault lit une valeur `@chemin` comme le contenu du fichier `chemin`. Les 3 autres clés ont un préfixe fixe (`sk_`, `whsec_`, `s-s4t2ud-`).
- **Erreur d'écriture** : le script révoque son token avant de s'arrêter.
- **`put` ou `patch`** : `secret/stripe` et `secret/grafana` sont écrits avec `kv put`, qui remplace tout le chemin. Ils n'ont qu'une clé, et seul ce script les écrit. `secret/backend` est complété avec `kv patch`, qui ajoute des clés sans toucher aux autres : un `put` effacerait `JWT_SECRET` et `OAUTH_PENDING_SECRET`.
- **Versions** : chaque écriture crée une nouvelle version du chemin (KV v2). Après un premier `make vault-secrets`, `secret/backend` est en version 2.
- **Pas de `-T`** dans la cible du Makefile : `-T` empêche Docker de donner un terminal au conteneur, et `stty` en a besoin. La cible ne passe pas non plus par `spin`, qui envoie la sortie dans un fichier : les questions ne s'afficheraient pas.

## Policies et AppRole

Les trois étages :

- **Les chemins du KV** sont les tiroirs où sont rangés les secrets.
- **Les policies** disent quels tiroirs chaque rôle peut ouvrir. C'est là que se décident les droits.
- **AppRole** vérifie l'identité d'un service et lui remet un token qui porte sa policy.

Un service se connecte avec son `role_id` (son identifiant) et son `secret_id` (son mot de passe). Il reçoit un token avec sa policy, plus la policy `default` de Vault.

### Qui lit quoi

Les policies des services sont en lecture seule (`read`). Seul `admin` peut écrire.

| Rôle (policy et rôle AppRole) | Droits |
|---|---|
| `backend` | Lit `secret/backend`, `secret/stripe`, `secret/db` |
| `backup` | Lit `secret/backup`, `secret/db` |
| `create-monitoring-role` | Lit `secret/metrics-db`, `secret/db` |
| `db` | Lit `secret/db` |
| `grafana` | Lit `secret/grafana` |
| `postgres-exporter` | Lit `secret/metrics-db` |
| `stripe-cli` | Lit `secret/stripe` |
| `admin` | Écrit dans `secret/stripe`, `secret/grafana`, `secret/backend` (`create`, `update`, `patch`), **sans pouvoir lire** |

Deux règles de nommage :

- **Un fichier de policy porte le nom de son rôle.** Le script s'en sert pour créer le rôle AppRole et choisir le volume `approle-<nom>`.
- **Un chemin porte le nom d'un groupe de secrets**, lus par exactement les mêmes services. Par exemple, la clé Stripe est lue par `backend` et `stripe-cli` : elle a son propre chemin, `secret/stripe`. Sinon, `stripe-cli` devrait lire `secret/backend`, et verrait aussi le `JWT_SECRET`.

Avec le KV v2, les données sont sous `secret/data/`. Dans les fichiers `.hcl`, on écrit donc `secret/data/grafana`, alors que la commande `vault kv get secret/grafana` cache ce `data/`.

## Choix et justifications

**Descellement automatique avec la clé dans un fichier.** Trois options existaient :

| Option | Avantage | Problème |
|---|---|---|
| Descellement manuel (un humain tape la clé) | La clé n'est jamais sur le disque | Casse le « tout démarre avec `make` » |
| Auto-unseal par un KMS (cloud, ou un 2e Vault) | La solution de production | Demande un cloud, ou un 2e coffre qui doit lui-même être descellé |
| **Clé dans un fichier, `vault-init` descelle** | Tout démarre avec `make` | La clé est sur la même machine que les données |

**La clé dans un volume à part.** `key-vault` est séparé de `vault-data`, et seul `vault-init` le monte. Une copie de `vault-data` seule (par exemple une sauvegarde) reste chiffrée et inutilisable.

**1 clé, seuil 1.** Vault peut découper la clé en plusieurs morceaux (Shamir). Ici, tous les morceaux seraient dans le même fichier : les découper n'apporterait rien.

**Root token révoqué.** La doc de Vault recommande de n'utiliser le root token que pour la configuration initiale, puis de le révoquer. Il n'est jamais écrit sur le disque : il ne vit que dans une variable du script, le temps de la configuration.

**Un rôle `admin` qui écrit sans lire.** Après l'init, il faut un token qui a le droit d'écrire des secrets. Trois options existaient :

| Option | Avantage | Problème |
|---|---|---|
| Garder le root token | Simple | Tous les droits, sans limite de temps. La doc de Vault demande de le révoquer |
| Recréer un root token avec `generate-root` | Le root token n'existe que le temps de l'opération | Depuis Vault 2.x, l'endpoint demande déjà un token. Le rouvrir (`enable_unauthenticated_access`) exposerait un endpoint sans authentification |
| **Rôle AppRole `admin`, en écriture seule, sur ses 3 chemins** | Si ses identifiants sont volés, aucun secret n'est lisible | Il peut quand même remplacer les secrets de ces 3 chemins |

Son volume `approle-admin` n'est monté que dans `vault-init`, qui détient déjà la clé de descellement : il n'ajoute pas de nouvelle cible.

**Secrets internes générés par `vault-init`.** Personne ne les choisit : pas de mot de passe faible, pas de valeur par défaut oubliée. Ils vont de `/dev/urandom` à Vault sans passer par un fichier.

**Secrets externes saisis au clavier.** Les lire dans le `.env` obligerait à garder ce fichier rempli de secrets, ce que Vault doit justement éviter. La saisie masquée ne laisse de trace ni à l'écran, ni dans l'historique du shell, contrairement à `make vault-secrets STRIPE_SECRET_KEY=...`.

**`vault-init` tourne en root dans son conteneur** (`user: "0:0"`). L'image tourne par défaut avec l'utilisateur `vault` (uid 100), et Docker crée au nom de root les dossiers de montage qui n'existent pas dans l'image : `vault` ne pourrait pas y écrire. Être root dans ce conteneur ajoute peu de risque : il détient déjà la clé de descellement et, au premier lancement, le root token. Il n'expose aucun port.

**Un volume par service pour le secret zéro.** Le `role_id` et le `secret_id` sont le « secret zéro » : le premier identifiant, qu'on ne peut pas ranger dans Vault, car il sert justement à s'y connecter. Avec un seul volume partagé, un service piraté lirait les identifiants des autres, se connecterait à leur place et recevrait leur policy. Avec un volume par service, chacun ne voit que les siens.

**Le fichier témoin.** Il est écrit à la toute fin de la configuration. Sans lui, une initialisation interrompue donnerait un Vault descellé et healthy, mais vide, sans aucune erreur visible.

**Mode serveur et `raft`.** Le mode dev garde tout en mémoire et démarre déjà descellé : il ne convient qu'aux essais. `disable_mlock = true` suit la doc de Vault, qui le recommande fortement avec le stockage `raft`.

**Pourquoi Vault, si Compose sait déjà limiter les variables par service ?** Les variables d'environnement sont lisibles en clair dans `.env` et avec `docker inspect`. Dans Vault, les secrets sont chiffrés sur le disque, chaque service n'obtient que ses chemins, et un token finit par expirer. Ici, au bout de 32 jours au plus : c'est la durée par défaut, et aucun rôle ne la réduit encore (voir [Limites et suite](#limites-et-suite)).

## Fonctionne en root et en rootless

Testé avec Docker Desktop (Mac) et avec Docker rootless (PC de l'école).

- Tous les volumes écrits par un conteneur sont des **volumes nommés**. En rootless, Docker les range dans son propre dossier de données (sur les PC de l'école : `/goinfre`), pas dans `/home`. Aucun fichier n'est créé dans le repo.
- Les bind mounts (`config.hcl`, les scripts, les policies) sont en lecture seule.
- En rootless, le root du conteneur `vault-init` correspond à l'utilisateur qui lance Docker.
- `disable_mlock = true` : Vault n'a pas besoin de la capability `IPC_LOCK`.

## Vérifier que tout fonctionne

### 1. Le premier démarrage

Repartir d'un Vault vierge (voir [Repartir de zéro](#repartir-de-zéro)), puis :

```bash
make
docker compose logs vault-init
docker compose exec vault vault status; echo "code=$?"
```

**Vérification :** dans les logs, dans cet ordre :

- le statut de Vault, avec `HA Mode standby` ;
- souvent, une ligne `wget: server returned error: HTTP/1.1 429 Too Many Requests`. Ce n'est pas une erreur : c'est l'attente que Vault devienne actif ;
- un `Success!` pour le KV, pour AppRole, puis pour chaque policy et chaque rôle, `admin` compris ;
- 4 blocs `Secret Path` : `secret/data/db`, `secret/data/backup`, `secret/data/metrics-db`, `secret/data/backend` ;
- enfin, `Success! Revoked token`.

Aucune clé, aucun token, aucune valeur de secret n'apparaît. Le statut affiche `Initialized true`, `Sealed false`, et `code=0`.

### 2. La clé est protégée

```bash
docker compose exec vault-init ls -la /vault/file
```

**Vérification :** `.key_unseal` est en `-rw-------`. Sans `-a`, `ls` ne l'affiche pas : son nom commence par un point.

### 3. Vault se redescelle tout seul

```bash
docker compose restart vault
docker compose exec vault vault status; echo "code=$?"
```

**Vérification :** juste après le redémarrage, `Sealed true` et `code=2`. Relancer la deuxième commande 15 s plus tard : `Sealed false` et `code=0`.

### 4. Les données survivent à un redémarrage complet

```bash
docker compose exec vault vault status | grep 'Cluster ID'
make down && make
docker compose exec vault vault status | grep 'Cluster ID'
```

**Vérification :** le même `Cluster ID` avant et après. Une nouvelle initialisation aurait créé un nouveau cluster, avec un autre ID.

### 5. Chaque service est isolé

Se connecter avec le rôle `grafana`. Le token est gardé dans une variable du terminal, sans être affiché :

```bash
TOKEN=$(docker compose exec -T vault-init sh -c 'vault write -field=token auth/approle/login role_id="$(cat /vault/approle/grafana/role_id)" secret_id="$(cat /vault/approle/grafana/secret_id)"')
```

Puis lire son chemin, lire celui de la base, et tenter d'écrire :

```bash
docker compose exec -T -e VAULT_TOKEN="$TOKEN" vault-init vault kv get secret/grafana
docker compose exec -T -e VAULT_TOKEN="$TOKEN" vault-init vault kv get secret/db
docker compose exec -T -e VAULT_TOKEN="$TOKEN" vault-init vault kv put secret/grafana test=1
```

**Vérification :**

| Commande | Réponse attendue | Sens |
|---|---|---|
| `kv get secret/grafana` | `No value found` avant `make vault-secrets`, le mot de passe après | Autorisé |
| `kv get secret/db` | `permission denied` | Refusé : ce n'est pas un chemin de `grafana` |
| `kv put secret/grafana` | `permission denied` | Refusé : la policy est en lecture seule |

Révoquer ensuite ce token de test :

```bash
docker compose exec -T -e VAULT_TOKEN="$TOKEN" vault-init vault token revoke -self && unset TOKEN
```

### 6. La saisie des secrets externes

```bash
make vault-secrets
```

**Vérification :** 4 questions, et ce qu'on tape ne s'affiche pas. Puis 3 blocs `Secret Path` : `secret/data/stripe`, `secret/data/grafana`, `secret/data/backend`, ce dernier en `version 2`. Enfin, `Success! Revoked token`.

### 7. Le backend voit ses 4 clés

Se connecter comme au test 5, avec `backend` à la place de `grafana` dans les deux chemins. Puis :

```bash
docker compose exec -T -e VAULT_TOKEN="$TOKEN" vault-init vault kv get secret/backend
```

**Vérification :** 4 clés : `FORTY_TWO_SECRET`, `JWT_SECRET`, `OAUTH_PENDING_SECRET` et `STRIPE_WEBHOOK_SECRET`. Le `patch` n'a pas effacé les clés générées. Révoquer ensuite le token, comme au test 5.

### 8. L'admin écrit, mais ne lit pas

Se connecter comme au test 5, avec `admin` à la place de `grafana`. Puis :

```bash
docker compose exec -T -e VAULT_TOKEN="$TOKEN" vault-init vault kv get secret/backend
docker compose exec -T -e VAULT_TOKEN="$TOKEN" vault-init vault kv put secret/db test=1
```

**Vérification :** `permission denied` pour les deux. `admin` ne lit rien, et n'écrit que dans ses 3 chemins. Le test 6 a déjà montré qu'il peut y écrire. Révoquer ensuite le token, comme au test 5.

## Ajouter un secret

Pour choisir le chemin, suivre la règle de nommage de [Qui lit quoi](#qui-lit-quoi). Indiquer aussi ce chemin dans `.env.example`.

**Un secret externe :**

1. Dans `scripts/vault/vault-secrets.sh`, ajouter la saisie avec `ask`, et son test `[ -z ]`.
2. Ajouter son écriture : `kv patch` s'il rejoint un chemin qui a déjà des clés, `kv put` s'il a un chemin à lui.
3. Si c'est un nouveau chemin, le donner en écriture dans `admin.hcl` et en lecture aux policies des services concernés. Puis [repartir de zéro](#repartir-de-zéro) : les policies ne sont écrites qu'au premier lancement.
4. Lancer `make vault-secrets`.

**Un secret interne :**

1. Dans `scripts/vault/vault-init.sh`, après la boucle des policies, l'ajouter avec `"$(gen)"` : dans un nouveau `vault kv put`, ou dans le `put` de son chemin.
2. Si c'est un nouveau chemin, le donner en lecture aux policies des services concernés.
3. [Repartir de zéro](#repartir-de-zéro) : la génération n'a lieu qu'au premier lancement.

## Ajouter un service

1. Créer `infra/vault/policies/<service>.hcl`, avec les chemins dont il a besoin, en lecture seule.
2. Déclarer un volume `approle-<service>` en bas de `docker-compose.yml`, et le monter dans `vault-init` sur `/vault/approle/<service>`.
3. Repartir de zéro (voir ci-dessous) : policies et rôles ne sont créés qu'au premier lancement.

Si le volume est oublié, le script s'arrête sur `Error: Unable to write role_id`.

## Repartir de zéro

`make fclean` efface tous les volumes, **y compris la base de données**. Pour effacer seulement Vault :

```bash
docker compose rm -sf vault vault-init
docker volume rm transcendence_vault-data transcendence_key-vault $(docker volume ls -q --filter name=transcendence_approle)
make
make vault-secrets
```

Vault est alors réinitialisé : nouvelle clé, nouveaux identifiants pour chaque rôle, nouveaux secrets internes. Les secrets externes sont à saisir de nouveau.

## Pièges connus

- **`/vault/file` a deux sens.** Dans `vault`, c'est `vault-data` (les données). Dans `vault-init`, c'est `key-vault` (la clé). Ce sont deux volumes différents, montés sur le même chemin.
- **`local node not active but active cluster node not found`** (code 500) : une écriture est partie avant que Vault soit actif (voir [Premier lancement](#premier-lancement)). D'où l'attente d'un `200` sur `/v1/sys/health` après le descellement. Sur une machine rapide, l'erreur peut ne jamais apparaître : c'est une course de vitesse.
- **`wget: server returned error: HTTP/1.1 429 Too Many Requests`** dans les logs de `vault-init` : ce n'est pas une erreur. Vault utilise ce code pour dire « en standby ».
- **`Error: healthcheck after unseal`** : Vault n'est toujours pas actif 15 s après le descellement. Regarder `docker compose logs vault`.
- **`Error: vault init failed, see docs/vault.md 'Repartir de zero'`** en boucle : Vault est initialisé, mais le fichier témoin manque. Deux causes possibles :
  - une initialisation s'est interrompue : le root token est perdu et Vault n'est pas configuré ;
  - le volume `key-vault` a été supprimé : la clé est partie avec le témoin, et Vault ne pourra plus jamais être descellé.

  Dans les deux cas, il faut [repartir de zéro](#repartir-de-zéro). Préférer cette commande à `make re`, qui efface aussi la base.
- **`Error key lost remove volume and restart vault contener`** en boucle : le témoin existe, mais le fichier de clé est vide ou absent. Sans la clé, Vault ne peut plus jamais être descellé : repartir de zéro.
- **Une valeur qui commence par `@`** est lue par la CLI de Vault comme un chemin de fichier. `vault-secrets.sh` refuse donc un mot de passe Grafana qui commence par `@`.
- **`kv put` remplace tout le chemin.** Pour ajouter une clé à un chemin qui en a déjà, il faut `kv patch`. `patch` demande la capability `patch`, et un chemin qui existe déjà.
- **`make vault-secrets` a besoin d'un terminal.** Il échoue dans un script, en CI, ou avec `exec -T`.
- **Modifier un fichier `.hcl` ne change rien** sur un Vault déjà initialisé : les policies ne sont écrites qu'au premier lancement.
- **Pas de `set -e` dans le script** : `vault status` et `vault operator init -status` renvoient `2` en fonctionnement normal. Avec `set -e`, le script s'arrêterait en silence, avec le code 2. Chaque commande importante a son propre `|| { ...; exit 1; }`.
- **Guillemets** : `sh` découpe une variable sans guillemets, `zsh` non. Un test qui marche dans le terminal du Mac peut casser dans le conteneur. Toujours écrire `"$VAR"`, et tester avec `sh -c '...'`. `sh -n scripts/vault/vault-init.sh` vérifie la syntaxe sans rien exécuter.
- **`Permission denied` dans un volume** : l'image tourne en uid 100, et un dossier de montage absent de l'image est créé au nom de root. D'où `user: "0:0"` sur `vault-init`.
- **`generate-root` refusé** (`403 permission denied`) : depuis Vault 2.x, cet endpoint demande un token. L'ancien comportement se réactive avec `enable_unauthenticated_access = ["generate-root"]` dans `config.hcl`. On ne l'a pas fait : voir le rôle `admin` dans [Choix et justifications](#choix-et-justifications).
- **Changement de volumes ou de `command:`** dans le compose : il faut `docker compose up -d <service>`, pas `restart`, qui relance l'ancien conteneur.

## Limites et suite

À faire dans les tickets suivants :

- **Les services ne lisent pas encore Vault.** Chaque volume `approle-<service>` devra être monté en lecture seule dans son service. Les fichiers appartiennent à root, en `600` : le service qui les lit devra en avoir le droit. `DATABASE_URL` devra être reconstruite à partir de `secret/db`. Ensuite seulement, on pourra retirer les secrets du `.env`.
- **Le mot de passe de la base ne correspondra pas.** Postgres ne lit `POSTGRES_PASSWORD` qu'à la création de son volume. Le mot de passe généré dans Vault sera différent de celui d'une base existante : il faudra recréer la base, ou changer le mot de passe dans Postgres.
- **Pas de TLS** (`tls_disable = true`) : les échanges avec Vault passent en clair sur le réseau Docker. Il faudra un certificat valable pour le nom `vault`, que chaque client devra reconnaître.
- **Un réseau Docker dédié à Vault**, avec seulement `vault`, `vault-init` et ses clients. Aujourd'hui, Vault est sur le réseau `default` du compose : tous les conteneurs peuvent le joindre.
- **Des TTL courts sur les rôles AppRole** (`token_ttl`, `token_max_ttl`), pour qu'un token volé expire vite.

Limites connues :

- **Une configuration interrompue ne se reprend pas.** Le root token n'est jamais écrit sur le disque. Si une étape échoue au premier lancement, il est perdu : Vault reste initialisé mais pas configuré, et la seule sortie est de [repartir de zéro](#repartir-de-zéro). C'est le prix pour ne jamais laisser le root token sur le disque.
- Quelqu'un qui a accès à Docker sur la machine peut lire tous les volumes, donc la clé de descellement et tous les identifiants.
- **Personne ne peut administrer Vault après l'init.** Le root token est révoqué, et `admin` n'écrit que des secrets. Personne ne peut donc révoquer un token, changer une policy ou activer l'audit. Un token AppRole reste valable jusqu'à 32 jours (durée par défaut). En cas de fuite, la seule parade est de repartir de zéro.
- La clé de descellement passe en argument de `vault operator unseal`. Pendant cette commande, elle est visible dans la liste des processus de la machine.
- **Les secrets sont à deux endroits** : dans Vault, et dans le `.env` que les services lisent encore. Changer une clé avec `make vault-secrets` ne change pas le `.env`.
- `make vault-secrets` redemande les 4 valeurs à chaque fois : on ne peut pas en changer une seule.
- Le rôle `admin` ne lit rien, mais peut remplacer les secrets de `secret/stripe`, `secret/grafana` et `secret/backend`, `JWT_SECRET` compris.
- Pendant un `vault kv put`, la valeur passe en argument de la commande. Quelqu'un qui a accès à la machine pourrait la voir un instant dans la liste des processus. Il a de toute façon déjà accès à Docker, donc à tout.
- Les `secret_id` n'expirent pas et n'ont pas de limite d'usage.
- Pendant les 10 s qui suivent un redémarrage de `vault`, il reste scellé : aucun service ne peut lire de secret.
- `vault-data` n'est pas sauvegardé : `make backup` ne sauvegarde que la base. Si le volume est perdu, Vault doit être réinitialisé.
- Aucun journal d'audit n'est activé : Vault ne garde pas de trace de qui a lu quoi.
