# Vault : le coffre à secrets

Ce document explique comment Vault est installé, initialisé et descellé, comment chaque service s'identifie, et comment vérifier que tout fonctionne.

Ce ticket prépare le coffre. Aucun secret de l'application n'y est encore rangé : les services lisent toujours le `.env` (voir [Limites et suite](#limites-et-suite)).

Toutes les commandes se lancent à la racine du projet.

## Vue d'ensemble

```mermaid
flowchart LR
    init[vault-init<br/>initialise, configure,<br/>redescelle] -->|HTTP :8200| vault[vault<br/>mode serveur]
    vault --> data[(vault-data<br/>données chiffrées)]
    init --> key[(key-vault<br/>clé de descellement<br/>+ fichier témoin)]
    init --> approle[(approle-*<br/>role_id + secret_id<br/>un volume par service)]
    approle -.->|ticket suivant| svc[services]
```

- **vault** est le serveur, en mode serveur (pas en mode dev). Il range ses données, chiffrées, dans le volume `vault-data` (stockage `raft`). Aucun port n'est publié : on ne le joint que depuis le réseau Docker, sur `http://vault:8200`. L'interface web est activée (`ui = true`) mais injoignable depuis la machine.
- **vault-init** est un petit conteneur, avec la même image. Il lance `scripts/vault-init.sh`. Au premier lancement, il initialise et configure Vault. Ensuite, il reste allumé et redescelle Vault si besoin.

**Scellé ou descellé ?** Au démarrage, Vault est scellé : il a ses données, mais pas la clé pour les déchiffrer. Le descellement lui donne cette clé, qu'il garde en mémoire. Chaque redémarrage du conteneur `vault` le rescelle.

| Volume | Monté par | Contenu |
|---|---|---|
| `vault-data` | `vault`, sur `/vault/file` | Les données de Vault, chiffrées |
| `key-vault` | `vault-init`, sur `/vault/file` | La clé de descellement (`.key_unseal`) et le fichier témoin (`cookie_file`) |
| `approle-<service>` (7 volumes) | `vault-init`, sur `/vault/approle/<service>` | Le `role_id` et le `secret_id` du service |

## Les fichiers

| Fichier | Rôle |
|---|---|
| `infra/vault/config.hcl` | Configuration du serveur : stockage `raft`, écoute HTTP sur le port 8200, `disable_mlock` |
| `scripts/vault-init.sh` | Initialisation, descellement, KV, policies, AppRole |
| `infra/vault/policies/*.hcl` | Une policy par service |
| `docker-compose.yml` (services `vault` et `vault-init`) | Les deux services et leurs volumes |

## Démarrage

### Premier lancement

`vault operator init -status` renvoie `2` (pas initialisé). Le script fait alors, dans cet ordre :

1. `vault operator init` avec 1 clé et un seuil de 1. La sortie est gardée dans une variable : la clé et le root token n'apparaissent jamais dans les logs.
2. La clé est écrite **tout de suite** dans `key-vault`, en `600` (grâce à `umask 077`). Si le script plante plus loin, la clé n'est pas perdue.
3. Premier descellement.
4. Activation du KV v2 sur `secret/`.
5. Activation d'AppRole.
6. Pour chaque fichier de `infra/vault/policies/` : la policy, le rôle AppRole du même nom, puis le `role_id` et le `secret_id`, écrits dans le volume `approle-<service>`.
7. Révocation du root token.
8. Écriture du fichier témoin `cookie_file` dans `key-vault`. Il prouve que la configuration est allée jusqu'au bout.

Chaque étape est vérifiée : si l'une échoue, le script s'arrête avec un message qui dit laquelle.

### Lancements suivants

`vault operator init -status` renvoie `0` (déjà initialisé). Le script vérifie seulement que le fichier témoin existe :

- s'il existe, il passe directement à la boucle de descellement ;
- s'il manque, une initialisation précédente s'est arrêtée en route. Vault est initialisé mais pas configuré, et le root token est perdu. Le script s'arrête avec `Error: vault init failed, use <make re>` (voir [Pièges connus](#pièges-connus)).

### La boucle de descellement

Toutes les 10 s, `vault-init` lance `vault status`. S'il renvoie `2` (scellé), il descelle Vault avec la clé du fichier.

| Code de `vault status` | Sens |
|---|---|
| 0 | Descellé |
| 1 | Erreur (Vault injoignable) |
| 2 | Scellé |

### Ordre de démarrage

`vault-init` attend que `vault` soit **démarré** (`service_started`), pas **healthy**. Le healthcheck de `vault` interroge `/v1/sys/health`, qui répond `501` tant que Vault n'est pas initialisé, et `503` tant qu'il est scellé. `vault` ne devient donc healthy qu'une fois descellé par `vault-init` : attendre `service_healthy` bloquerait tout.

`make` lance `docker compose up --wait`, qui attend que `vault` soit healthy. Quand `make` se termine sans erreur, Vault est donc descellé.

## Policies et AppRole

Les trois étages :

- **Les chemins du KV** sont les tiroirs où seront rangés les secrets.
- **Les policies** disent quels tiroirs chaque service peut ouvrir. C'est là que se décident les droits.
- **AppRole** vérifie l'identité d'un service et lui remet un token qui porte sa policy.

Un service se connecte avec son `role_id` (son identifiant) et son `secret_id` (son mot de passe). Il reçoit un token avec sa policy, plus la policy `default` de Vault.

### Qui lit quoi

Toutes les policies sont en lecture seule (`read`).

| Service (policy et rôle) | Chemins lus |
|---|---|
| `backend` | `secret/backend`, `secret/stripe`, `secret/db` |
| `backup` | `secret/backup`, `secret/db` |
| `create-monitoring-role` | `secret/metrics-db`, `secret/db` |
| `db` | `secret/db` |
| `grafana` | `secret/grafana` |
| `postgres-exporter` | `secret/metrics-db` |
| `stripe-cli` | `secret/stripe` |

Deux règles de nommage :

- **Un fichier de policy porte le nom d'un service.** Le script s'en sert pour créer le rôle AppRole et choisir le volume.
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

**`vault-init` tourne en root dans son conteneur** (`user: "0:0"`). L'image tourne par défaut avec l'utilisateur `vault` (uid 100), et Docker crée au nom de root les dossiers de montage qui n'existent pas dans l'image : `vault` ne pourrait pas y écrire. Être root dans ce conteneur ajoute peu de risque : il détient déjà la clé de descellement et, au premier lancement, le root token. Il n'expose aucun port.

**Un volume par service pour le secret zéro.** Le `role_id` et le `secret_id` sont le « secret zéro » : le premier identifiant, qu'on ne peut pas ranger dans Vault, car il sert justement à s'y connecter. Avec un seul volume partagé, un service piraté lirait les identifiants des autres, se connecterait à leur place et recevrait leur policy. Avec un volume par service, chacun ne voit que les siens.

**Le fichier témoin.** Il est écrit à la toute fin de la configuration. Sans lui, une initialisation interrompue donnerait un Vault descellé et healthy, mais vide, sans aucune erreur visible.

**Mode serveur et `raft`.** Le mode dev garde tout en mémoire et démarre déjà descellé : il ne convient qu'aux essais. `disable_mlock = true` suit la doc de Vault, qui le recommande fortement avec le stockage `raft`.

**Pourquoi Vault, si Compose sait déjà limiter les variables par service ?** Les variables d'environnement sont lisibles en clair dans `.env` et avec `docker inspect`. Dans Vault, les secrets sont chiffrés sur le disque, un token volé peut être révoqué ou expirer, et chaque service n'obtient que ses chemins.

## Fonctionne en root et en rootless

- Tous les volumes écrits par un conteneur sont des **volumes nommés**. En rootless, Docker les range dans son propre dossier de données (sur les PC de l'école : `/goinfre`), pas dans `/home`. Aucun fichier n'est créé dans le repo.
- Les bind mounts (`config.hcl`, le script, les policies) sont en lecture seule.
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

**Vérification :** dans les logs, un `Success!` pour le KV, pour AppRole, puis pour chaque policy et chaque rôle, et enfin `Success! Revoked token`. Aucune clé ni aucun token n'apparaît. Le statut affiche `Initialized true`, `Sealed false`, et `code=0`.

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
| `kv get secret/grafana` | `No value found` | Autorisé, mais le chemin est encore vide |
| `kv get secret/db` | `permission denied` | Refusé : ce n'est pas un chemin de `grafana` |
| `kv put secret/grafana` | `permission denied` | Refusé : la policy est en lecture seule |

Révoquer ensuite ce token de test :

```bash
docker compose exec -T -e VAULT_TOKEN="$TOKEN" vault-init vault token revoke -self
```

## Ajouter un secret

Pas encore possible, et c'est voulu pour ce ticket :

- le root token est révoqué ;
- les policies des services sont en lecture seule ;
- `vault operator generate-root`, qui recrée un root token à partir de la clé de descellement, demande un token depuis Vault 2.x (voir [Pièges connus](#pièges-connus)).

Le ticket suivant ajoute un rôle `admin`, limité à `create` et `update` sur `secret/` : il peut écrire des secrets, mais pas les lire.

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
```

Vault est alors réinitialisé : nouvelle clé, nouveaux identifiants pour chaque service.

## Pièges connus

- **`/vault/file` a deux sens.** Dans `vault`, c'est `vault-data` (les données). Dans `vault-init`, c'est `key-vault` (la clé). Ce sont deux volumes différents, montés sur le même chemin.
- **Initialisation interrompue** : `vault-init` redémarre en boucle avec `Error: vault init failed, use <make re>`. Le root token est perdu et Vault n'est pas configuré : il faut repartir de zéro. Préférer la commande de [Repartir de zéro](#repartir-de-zéro) à `make re`, qui efface aussi la base.
- **Clé perdue** : `Error key lost remove volume and restart vault contener` en boucle. Vault est initialisé, mais `key-vault` est vide (volume supprimé à la main, par exemple). Sans la clé, Vault ne peut plus jamais être descellé : repartir de zéro.
- **Modifier un fichier `.hcl` ne change rien** sur un Vault déjà initialisé : les policies ne sont écrites qu'au premier lancement.
- **Pas de `set -e` dans le script** : `vault status` et `vault operator init -status` renvoient `2` en fonctionnement normal. Avec `set -e`, le script s'arrêterait en silence, avec le code 2. Chaque commande importante a son propre `|| { ...; exit 1; }`.
- **Guillemets** : `sh` découpe une variable sans guillemets, `zsh` non. Un test qui marche dans le terminal du Mac peut casser dans le conteneur. Toujours écrire `"$VAR"`, et tester avec `sh -c '...'`. `sh -n scripts/vault-init.sh` vérifie la syntaxe sans rien exécuter.
- **`Permission denied` dans un volume** : l'image tourne en uid 100, et un dossier de montage absent de l'image est créé au nom de root. D'où `user: "0:0"` sur `vault-init`.
- **`generate-root` refusé** (`403 permission denied`) : depuis Vault 2.x, cet endpoint demande un token. L'ancien comportement se réactive avec `enable_unauthenticated_access = ["generate-root"]` dans `config.hcl` ; on ne l'a pas fait (voir [Ajouter un secret](#ajouter-un-secret)).
- **Changement de volumes ou de `command:`** dans le compose : il faut `docker compose up -d <service>`, pas `restart`, qui relance l'ancien conteneur.

## Limites et suite

À faire dans les tickets suivants :

- **Les secrets ne sont pas encore dans Vault.** Les chemins sont vides, et les services lisent toujours le `.env`. Le ticket suivant générera les secrets internes (`POSTGRES_PASSWORD`, `JWT_SECRET`…) directement dans Vault, et y rangera les clés externes (Stripe, intra 42), saisies une fois via le `.env`.
- **Pas de rôle `admin`** : personne ne peut ajouter de secret (voir [Ajouter un secret](#ajouter-un-secret)).
- **Pas de TLS** (`tls_disable = true`) : les échanges avec Vault passent en clair sur le réseau Docker. Il faudra un certificat valable pour le nom `vault`, que chaque client devra reconnaître.
- **Les identifiants AppRole ne sont lus par aucun service.** Chaque volume `approle-<service>` devra être monté en lecture seule dans son service. Les fichiers appartiennent à root, en `600` : le service qui les lit devra en avoir le droit.

Limites connues :

- Quelqu'un qui a accès à Docker sur la machine peut lire tous les volumes, donc la clé de descellement et tous les identifiants.
- Les `secret_id` n'expirent pas et n'ont pas de limite d'usage.
- Pendant les 10 s qui suivent un redémarrage de `vault`, il reste scellé : aucun service ne peut lire de secret.
- `vault-data` n'est pas sauvegardé : `make backup` ne sauvegarde que la base. Si le volume est perdu, Vault doit être réinitialisé.
- Aucun journal d'audit n'est activé : Vault ne garde pas de trace de qui a lu quoi.
