# Vault : le coffre à secrets

Aucun service ne lit de secret dans le `.env` : chacun récupère les siens dans Vault, par son propre Vault Agent. Le `.env` ne contient que de la configuration. Toutes les commandes se lancent à la racine du projet.

## Vue d'ensemble

```mermaid
flowchart LR
    human((humain)) -->|make vault-secrets<br/>rôle admin| init
    init[vault-init<br/>initialise, configure,<br/>génère, redescelle] -->|HTTPS :8200| vault[vault<br/>mode serveur]
    vault --> data[(vault-data<br/>données chiffrées)]
    init --> key[(key-vault<br/>clé de descellement<br/>+ fichier témoin)]
    init --> approle[(approle-*<br/>role_id + secret_id<br/>un volume par rôle)]
    approle -->|lecture seule| agent[vault-agent-*<br/>un par service]
    agent -->|login AppRole<br/>+ lecture| vault
    agent -->|écrit| tmpfs[(secrets-*<br/>tmpfs, en RAM)]
    tmpfs -->|lecture seule| svc[service]
    certif[genere-certif-vault<br/>crée le certificat TLS<br/>une seule fois] -->|clé + certificat| vault
    certif -->|certificat seul| init & agent
```

- **vault** : le serveur, en mode serveur, stockage `raft` dans `vault-data`. Aucun port publié : seuls `vault-init` et les Agents le joignent, sur `https://vault:8200` (voir [Réseau et TLS](#réseau-et-tls)). L'interface web (`ui = true`) n'est joignable que depuis Docker rootful sous Linux, par l'IP du conteneur.
- **vault-init** : initialise et configure Vault au premier lancement, puis reste allumé pour le redesceller. `make vault-secrets` tourne aussi dedans.
- **genere-certif-vault** : crée la clé et le certificat TLS de Vault au premier lancement, puis s'arrête.
- **vault-agent-&lt;service&gt;** : se connecte avec le badge du service, lit ses secrets et les écrit dans un fichier en RAM que le service lit.

Vault démarre **scellé** : il a ses données, mais pas la clé pour les déchiffrer. Le descellement la lui donne. Chaque redémarrage de `vault` le rescelle.

| Volume | Monté par | Contenu |
|---|---|---|
| `vault-data` | `vault` (`/vault/file`) | Les données, chiffrées |
| `key-vault` | `vault-init` (`/vault/file`) | La clé de descellement (`.key_unseal`) et le fichier témoin (`cookie_file`) |
| `approle-<service>` (7) | `vault-init`, et l'Agent du service en `:ro` | Le badge du service : `role_id` et `secret_id` |
| `approle-admin` | `vault-init` seulement | Le badge du rôle `admin` |
| `key-tls-vault` | `genere-certif-vault`, et `vault` en `:ro` (`/vault/key-tls`) | La clé TLS (`vault.key`) |
| `certif-tls-vault` | `genere-certif-vault`, et `vault`, `vault-init`, les Agents en `:ro` (`/vault/cert-tls`) | Le certificat (`vault.crt`) |
| `secrets-<service>` (7, en RAM) | L'Agent (`/tmpfs`), et le service en `:ro` | Les secrets rendus par l'Agent |

| Fichier | Rôle |
|---|---|
| `infra/vault/config.hcl` | Config du serveur : `raft`, HTTPS sur 8200, TLS 1.3, `disable_mlock` |
| `infra/vault/policies/*.hcl` | Une policy par rôle : une par service, plus `admin` |
| `infra/vault/agents/*.hcl` | Config de chaque Agent : adresse, certificat, badge et templates |
| `scripts/vault/certif-vault.sh` | Création de la clé et du certificat TLS |
| `scripts/vault/vault-init.sh` | Init, descellement, policies, AppRole, badges, secrets générés, fausses clés |
| `scripts/vault/vault-secrets.sh` | Saisie des secrets externes (`make vault-secrets`) |
| `scripts/vault/entrypoint_backend.sh`, `entrypoint_stripe-cli.sh` | Chargent les secrets, puis lancent le programme |
| `Makefile` | `vault-secrets`, `PRISMA` (construit `DATABASE_URL`), avertissement des fausses clés |

## Démarrage

**Premier lancement** (`vault operator init -status` renvoie `2`). `vault-init.sh` fait, dans l'ordre :

1. Supprime un ancien fichier témoin éventuel (reste d'une installation précédente).
2. `vault operator init`, 1 clé, seuil 1. La sortie reste dans une variable : ni clé ni root token dans les logs.
3. Écrit la clé **tout de suite** dans `key-vault`, en `600` (`umask 077`).
4. Descelle, puis attend que Vault soit **actif** : `HA Mode active` dans `vault status` (15 s max). Avec `raft`, un nœud seul démarre en `standby` et devient leader en une seconde environ : une écriture pendant ce temps échoue. Le code de retour de `vault status` ne suffit pas : il vaut `0` dès que Vault est descellé.
5. Active le KV v2 sur `secret/` et AppRole.
6. Pour chaque fichier de `policies/` : la policy, le rôle AppRole du même nom (`token_ttl=15m`, `token_max_ttl=1h`), le badge écrit dans `approle-<nom>`, puis `chown` à l'uid de l'Agent (voir [Les uid](#les-uid)).
7. Génère les secrets internes et écrit les fausses clés externes.
8. Révoque le root token, puis écrit le fichier témoin `cookie_file` : la preuve que tout est allé au bout.

Chaque étape est vérifiée : en cas d'échec, le script dit laquelle et s'arrête.

**Lancements suivants** (`init -status` renvoie `0`). Si le témoin existe, le script passe à la boucle de descellement : toutes les 10 s, si `vault status` renvoie `2` (scellé), il descelle. Si le témoin manque, une init s'est arrêtée en route et le root token est perdu : `Error: vault init failed` (voir [Repartir de zéro](#repartir-de-zéro)). Les secrets ne sont donc générés qu'une fois.

**Ordre de démarrage.**

- `vault` attend que `genere-certif-vault` ait **fini** (`service_completed_successfully`).
- `vault-init` attend `vault` **démarré**, pas healthy : c'est lui qui le rend healthy, en le descellant (le healthcheck de `vault` est `vault status`).
- Le healthcheck de `vault-init` (`test -f /vault/file/cookie_file && vault status`) ne passe qu'une fois la config finie et Vault descellé.
- Chaque Agent attend `vault` **et** `vault-init` healthy. Démarrer un seul service tire donc toute la chaîne : service → Agent → `vault-init` → `vault` → `genere-certif-vault`.
- Chaque service attend son Agent healthy (`test -s` sur les fichiers rendus).
- `make` lance `docker compose up --wait` : quand il réussit, tout est configuré.

**Délais.** `start_period` : 30 s pour `vault` et `db` (`initdb` prend près d'une minute sur un disque lent), 60 s pour `vault-init`. Vault a environ 80 s pour devenir healthy. Au-delà, `make` échoue sur `vault is unhealthy`, et rien de ce qui dépend de Vault ne démarre. Regarder `docker compose logs vault-init`.

## Réseau et TLS

**Le réseau `vault-networks`.** `vault`, `vault-init` et les 7 Agents y sont, et ils ne sont que là : un service qui déclare `networks:` quitte le réseau `default`.

- Les autres conteneurs ne connaissent même pas le nom `vault` (`bad address`).
- `internal: true` coupe internet : un Agent piraté ne peut pas y envoyer ses secrets.
- Rien d'autre n'a besoin de ce réseau : les secrets passent aux services par les volumes en RAM, et `make vault-secrets` par `docker compose exec`.

**Le certificat.** Au premier lancement, `genere-certif-vault` crée une clé RSA 2048 et un certificat auto-signé pour le nom `vault` (`subjectAltName=DNS:vault`), valable 10 ans. Ensuite, il affiche `Certificate already exists` et s'arrête. Il reste sur le réseau `default`, car il a besoin d'internet pour installer `openssl`, à la création seulement.

| Fichier | Droits | Monté dans |
|---|---|---|
| `vault.key` | `0400`, uid 100 | `vault` seulement |
| `vault.crt` | `0444` | `vault`, `vault-init`, les Agents |

La clé prouve « je suis `vault` ». Avec elle, un conteneur piraté pourrait se faire passer pour Vault et récupérer les badges des Agents quand ils se connectent.

**Qui vérifie quoi.**

- **Le serveur** n'accepte que TLS 1.3 (`tls_min_version`), et refuse `http://`.
- **La CLI** (`vault` et `vault-init`) vérifie le certificat avec `VAULT_CACERT`, dans `environment:`. Ça couvre les healthchecks, `vault-init.sh` et `make vault-secrets`.
- **Les Agents** le vérifient avec `ca_cert`, dans le bloc `vault` de leur `.hcl`. `auto_auth` et `template` passent par cette connexion.

**Renouveler le certificat** (bientôt expiré, ou clé volée). Les secrets ne changent pas. Il faut tout arrêter, car Vault et ses clients gardent l'ancien en mémoire :

```bash
make down
docker volume rm transcendence_key-tls-vault transcendence_certif-tls-vault
make
```

## Les secrets

| Chemin | Clés | Origine |
|---|---|---|
| `secret/db` | `POSTGRES_PASSWORD` | Généré |
| `secret/backup` | `BACKUP_DB_PASSWORD` | Généré |
| `secret/metrics-db` | `METRICS_DB_PASSWORD` | Généré |
| `secret/grafana` | `GRAFANA_ADMIN_PASSWORD` | Généré |
| `secret/backend` | `JWT_SECRET`, `OAUTH_PENDING_SECRET` | Généré |
| `secret/backend` | `FORTY_TWO_SECRET`, `STRIPE_WEBHOOK_SECRET` | Fausse valeur, puis `make vault-secrets` |
| `secret/stripe` | `STRIPE_SECRET_KEY` | Fausse valeur, puis `make vault-secrets` |

**Génération** : `gen() { head -c 32 /dev/urandom | base64 | tr -d '/+=\n'; }`. Ça donne 256 bits, et seulement `[A-Za-z0-9]` (sans danger dans une URL ou dans `backend.env`).

**Fausses clés.** Le backend refuse de démarrer sans ses clés : il vérifie que `FORTY_TWO_SECRET` n'est pas vide, et les préfixes `sk_test_` et `whsec_`. Sans backend, nginx ne démarre pas. `vault-init` écrit donc des valeurs qui passent ces contrôles :

| Clé | Fausse valeur |
|---|---|
| `STRIPE_SECRET_KEY` | `sk_test_run_make_vault_secrets` |
| `STRIPE_WEBHOOK_SECRET` | `whsec_run_make_vault_secrets_<aléatoire>` |
| `FORTY_TWO_SECRET` | `run_make_vault_secrets` |

Le webhook a une fin aléatoire parce que le backend s'en sert pour **vérifier** les webhooks. Une valeur connue permettrait de signer un faux paiement réussi. Les deux autres servent à **appeler** Stripe et 42, qui les refusent. Tant qu'il reste une de ces valeurs, `make` et `make vault-secrets` finissent par `⚠️  Stripe and 42 keys are placeholders: run 'make vault-secrets'`.

**Mot de passe Grafana** (utilisateur : `GRAFANA_ADMIN_USER` du `.env`) : `docker compose exec vault-agent-grafana cat /tmpfs/admin_password`.

### `make vault-secrets`

Demande les 3 secrets externes (saisie masquée), se connecte avec le rôle `admin`, écrit (`kv put secret/stripe`, `kv patch secret/backend`), révoque son token. Ensuite, le Makefile arrête le backend, `stripe-cli` et leurs Agents, puis relance `up -d --wait`. Il faut arrêter les Agents, car sinon ils ne relisent le KV que toutes les 5 minutes. Enfin, il affiche l'avertissement s'il reste une fausse clé. À lancer après le premier lancement, et à chaque changement de clé.

- **`check()`** refuse une valeur sans le bon préfixe (`sk_test_`, `whsec_`, `s-s4t2ud-`) ou avec un caractère hors de `[A-Za-z0-9_-]`, **avant** le login : rien n'est écrit. Seul le webhook peut être laissé vide. Deux raisons :
  - une clé invalide ferait planter le backend en boucle ;
  - `backend.env` est exécuté par `sh`, donc un `"` ou un `$(…)` deviendrait du code en root.
- **`patch`, pas `put`**, sur `secret/backend` : un `put` effacerait `JWT_SECRET` et `OAUTH_PENDING_SECRET`. Un webhook vide n'est pas passé au `patch` : Vault garde la valeur en place.
- **Terminal obligatoire** : pas de `-T` (`stty` en a besoin) et pas de `spin`. Ça ne marche donc pas en CI : la CI tourne avec les fausses clés.
- **`stripe-cli`** n'est relancé que si `COMPOSE_PROFILES=stripe` est dans le `.env`. Sinon, lancer `docker compose --profile stripe up -d stripe-cli`.

### Obtenir le `STRIPE_WEBHOOK_SECRET`

**L'équipe l'a déjà** : le saisir avec les deux autres clés, en une seule passe. Il reste le même tant que la clé API ne change pas. Il se range dans le gestionnaire de mots de passe de l'équipe, pas dans le `.env`.

**Première fois, ou nouvelle clé API** : il est affiché par `stripe listen`, qui a besoin d'une vraie `sk_test_`. Il faut donc 2 passes :

1. `make vault-secrets` avec la vraie `sk_test_`, le vrai secret 42, et le webhook **vide**. La première fois, l'avertissement reste affiché. Avec une nouvelle clé API, il ne s'affiche pas : Vault a gardé l'ancien webhook.
2. `docker compose logs stripe-cli | grep -o 'whsec_[A-Za-z0-9]*'`.
3. `make vault-secrets` avec les 3 vraies valeurs.

Ne pas saisir de valeur provisoire à la place du vide : une valeur écrite dans une doc est connue de tous. Si on oubliait l'étape 3, n'importe qui pourrait confirmer une réservation sans payer, et l'avertissement ne le verrait pas.

## Policies et AppRole

Une policy dit quels chemins un rôle peut lire ou écrire. AppRole échange un badge (`role_id` + `secret_id`) contre un token qui porte cette policy. Le token vit 15 min : l'Agent le renouvelle jusqu'à 1 h, puis se reconnecte avec le badge.

| Rôle | Droits |
|---|---|
| `backend` | Lit `secret/backend`, `secret/stripe`, `secret/db` |
| `backup` | Lit `secret/backup`, `secret/db` |
| `create-monitoring-role` | Lit `secret/metrics-db`, `secret/db` |
| `db` | Lit `secret/db` |
| `grafana` | Lit `secret/grafana` |
| `postgres-exporter` | Lit `secret/metrics-db` |
| `stripe-cli` | Lit `secret/stripe` |
| `admin` | Écrit `secret/stripe` et `secret/backend` (`create`, `update`, `patch`), **sans lire** |

- **Un fichier de policy porte le nom de son rôle** : le script en déduit le rôle AppRole et le volume `approle-<nom>`.
- **Un chemin regroupe des secrets lus par exactement les mêmes services.** Par exemple, `secret/stripe` est séparé, sinon `stripe-cli` verrait `JWT_SECRET`.
- **Le préfixe `data/`** : en KV v2, les `.hcl` écrivent `secret/data/grafana`, alors que `vault kv get secret/grafana` le cache.

## Comment les services lisent leurs secrets

Exemple d'Agent (`infra/vault/agents/grafana.hcl`) :

```hcl
vault {
  address = "https://vault:8200"
  ca_cert = "/vault/cert-tls/vault.crt"
}

auto_auth {
  method {
    type = "approle"
    config = {
      role_id_file_path                   = "/vault/approle-grafana/role_id"
      secret_id_file_path                 = "/vault/approle-grafana/secret_id"
      remove_secret_id_file_after_reading = false
    }
  }
}

template {
  contents    = "{{ with secret \"secret/data/grafana\" }}{{ .Data.data.GRAFANA_ADMIN_PASSWORD }}{{ end }}"
  destination = "/tmpfs/admin_password"
  perms       = "0400"
}
```

L'Agent et son service partagent un volume nommé en RAM :

```yaml
  secrets-grafana:
    driver_opts: { type: tmpfs, device: tmpfs, o: "uid=472,mode=0700" }
```

Le dossier appartient à l'uid de l'Agent, en `0700` (sans `mode`, un tmpfs est en `1777`), et les fichiers sont en `0400`. Le service ne parle jamais à Vault et ne voit jamais son badge.

| Service | uid de l'Agent | Fichier | Monté sur | Lu par |
|---|---|---|---|---|
| `db` | 70 | `db_password` | `/run/secret` | `POSTGRES_PASSWORD_FILE` |
| `create-monitoring-role` | 100 | `db_password`, `metrics_db_password` | `/run/secrets` | `cat` dans le script |
| `postgres-exporter` | 65534 | `db_metrics_password` | `/run/secrets` | `--datasource.pass-file` |
| `backup` | `HOST_UID` | `db_password`, `backup_db_password` | `/run/secrets` | `cat` dans le script |
| `grafana` | 472 | `admin_password` | `/run/secrets` | `GF_SECURITY_ADMIN_PASSWORD=$__file{…}` |
| `backend` | 100 | `backend.env` | `/run/secret` | `entrypoint_backend.sh` |
| `stripe-cli` | 100 | `stripe_api_key` | `/run/secret` | `entrypoint_stripe-cli.sh` |

**Backend.** Il lit `process.env`. Son Agent écrit donc des lignes `export JWT_SECRET="…"`, et assemble `DATABASE_URL` avec le mot de passe de `secret/db` et `{{ env "POSTGRES_USER" }}`. L'entrypoint fait `. /run/secret/backend.env` puis `exec "$@"`. Il tourne aussi avec `docker compose run` (tests de la CI). Comme un `entrypoint` dans le compose efface le `CMD` de l'image, `command` le répète.

**stripe-cli.** Son entrypoint exporte `STRIPE_API_KEY` depuis le fichier, puis lance `exec stripe "$@"`. Son Agent a le même profil `stripe`.

### Les uid

- **L'Agent tourne avec l'uid de son service** : le `case` de `vault-init.sh` lui donne le badge, et le tmpfs lui appartient.
- **Si le service tourne en root** (`backend`, `stripe-cli`, `create-monitoring-role`), l'Agent tourne en `100` (`vault`). Root lit quand même.
- **`backup`** tourne en `HOST_UID`, fixé par le Makefile : `0` en rootless, `id -u` sinon. Son Agent aussi, avec `entrypoint: [ "vault" ]` (voir le piège `setcap`).
- **Toujours lancer la stack avec `make`.** `HOST_UID` est figé au premier lancement. Un `docker compose up` à la main prend `1000`, et l'Agent de `backup` ne lit plus son badge.

### Prisma sur la machine

`make migrate`, `studio`, `deploy` et `generate` lancent Prisma sur la machine. Le `.env` n'a plus de `DATABASE_URL` : la variable `PRISMA` du Makefile la construit. Elle prend `POSTGRES_USER` et `POSTGRES_DB` dans le `.env`, et le mot de passe avec `docker compose exec -T vault-agent-db cat /tmpfs/db_password`. Ne pas lancer `npx prisma` à la main.

## Choix et justifications

| Choix | Pourquoi | Écarté |
|---|---|---|
| Clé dans un fichier, descellement auto | Tout démarre avec `make` | Descellement à la main (casse « une commande ») ; auto-unseal KMS (demande un cloud ou un 2ᵉ Vault) |
| `key-vault` séparé de `vault-data` | Une copie des données seules reste chiffrée | Un seul volume |
| 1 clé, seuil 1 | Tous les morceaux Shamir seraient dans le même fichier | Shamir |
| Root token révoqué, jamais sur disque | Recommandation de la doc Vault | Le garder |
| Rôle `admin` en écriture seule | Un badge volé ne lit rien | Garder le root ; `generate-root` (Vault 2.x demande un token, le rouvrir exposerait un endpoint sans auth) |
| Secrets internes générés | Pas de mot de passe faible ni oublié | Les choisir à la main |
| Secrets externes saisis, masqués, vérifiés (`check()`) | Pas de secret dans le `.env` ni dans l'historique du shell ; ferme l'injection dans `backend.env` | Un fichier par secret lu par `cat` (6 secrets à reprendre) ; échapper dans le template (fragile) |
| `vault-init` en root | Les dossiers de montage sont créés par root ; il a déjà la clé | `user: vault` (ne peut pas écrire) |
| Un badge par volume, un Agent par service | Un service piraté ne voit que son badge | Un volume ou un Agent commun (une cible parfaite) |
| Vault Agent | Marche avec toutes les images, le service ne voit pas son badge | Script d'entrée (Grafana distroless n'a pas de shell) ; lecture par le programme (impossible pour Postgres et Grafana) |
| Volume nommé `tmpfs` | Partagé, en RAM, vidé à l'arrêt | Volume classique (disque) ; `tmpfs:` (non partageable) ; `secrets:` Compose (lus avant le démarrage) |
| Agent à l'uid du service | Moindre privilège | Agent root, fichiers lisibles par tous |
| Grafana avec login, mot de passe généré | Le sujet demande « Secure access to Grafana » ; les autres conteneurs joignent `grafana:3000` | Accès anonyme |
| Fausses clés au premier lancement | `make` marche, la CI aussi (pas de terminal) ; validé par l'équipe | Backend qui attend (nginx ne démarre pas) ; `make` qui demande les clés |
| TTL 15 min, 1 h max | Un token volé expire vite ; l'Agent se reconnecte seul (testé) | TTL par défaut, 768 h |
| Réseau dédié, `internal` | Un service piraté ne trouve pas Vault, un Agent piraté ne joint pas internet | Réseau `default` ; bridge normal (garde internet) |
| Certificat auto-signé, donné aux clients | Un seul serveur : pas de clé de CA en plus à protéger | Petite CA (utile avec plusieurs serveurs) ; `tls_skip_verify` (chiffre, mais accepte un faux Vault) |
| Clé et certificat dans deux volumes | La clé n'existe pas dans les conteneurs clients | Un seul volume |
| Certificat créé une seule fois, 10 ans | Les Agents déjà lancés ne reconnaîtraient pas un nouveau certificat | Un par `make`, comme nginx ; renouveler avant l'expiration (il faudrait quand même tout redémarrer) |
| `env_file` retiré | Un vieux `.env` réinjecterait des secrets dans `docker inspect` | Le garder |
| Prisma sur la machine | `migrate dev` doit écrire les migrations dans le repo | Prisma dans le conteneur |

Testé avec Docker Desktop (Mac) et Docker rootless (PC de l'école). Tous les volumes écrits sont des volumes nommés (dans `/goinfre` en rootless), et les bind mounts sont en lecture seule. En rootless, Docker traduit l'uid des tmpfs : `ls -ln` affiche bien `472`. Le TLS et le réseau dédié n'ont été testés qu'en rootless.

## Vérifier que tout fonctionne

Pour les tests 4 à 7, se connecter avec un rôle (ici `grafana`), sans afficher le token, puis le révoquer à la fin :

```bash
TOKEN=$(docker compose exec -T vault-init sh -c 'vault write -field=token auth/approle/login role_id="$(cat /vault/approle/grafana/role_id)" secret_id="$(cat /vault/approle/grafana/secret_id)"')
V="docker compose exec -T -e VAULT_TOKEN=$TOKEN vault-init vault"
# ... tests ...
$V token revoke -self && unset TOKEN V
```

| # | Commande | Attendu |
|---|---|---|
| 1 | Repartir de zéro, `make`, puis `docker compose logs vault-init` | `Success!` pour le KV, AppRole, chaque policy et rôle ; 6 `Secret Path` ; `Revoked token` ; aucune valeur. `make` finit par l'avertissement |
| 2 | `docker compose exec vault-init ls -la /vault/file` | `.key_unseal` en `-rw-------` |
| 3 | `docker compose restart vault`, puis `vault status` dans `vault` (2 fois, à 15 s d'écart) | `Sealed true` puis `Sealed false` |
| 4 | Rôle `grafana` : `$V kv get secret/grafana`, `$V kv get secret/db`, `$V kv put secret/grafana a=1` | Le mot de passe, puis `permission denied` deux fois |
| 5 | Rôle `admin` : `$V kv get secret/backend`, `$V kv put secret/db a=1` | `permission denied` deux fois |
| 6 | Rôle `backend` : `$V kv get secret/backend` | 4 clés, en `version 2` après `make vault-secrets` |
| 7 | N'importe quel rôle : `$V token lookup \| grep ttl` | `creation_ttl 15m` |
| 8 | `make vault-secrets` | 3 questions masquées (le webhook peut être vide), `Revoked token`, redémarrage ✓. Avec `pk_test_abc` en premier : `must start with sk_test_`, rien n'est écrit |
| 9 | `docker inspect` de chaque conteneur, filtré sur `PASSWORD\|SECRET\|DATABASE_URL` | Seulement `GF_SECURITY_ADMIN_PASSWORD=$__file{…}` et `POSTGRES_PASSWORD_FILE=…` : des chemins |
| 10 | `docker compose exec vault-agent-grafana ls -ln /tmpfs` | `-r--------`, propriétaire `472` |
| 11 | Dans `backup` : `psql -h db` avec `/run/secrets/db_password`, puis avec `PGPASSWORD=mauvais` | `1`, puis `password authentication failed` |
| 12 | `pg_up` dans les métriques de `postgres-exporter`, et `docker compose logs backup` | `pg_up 1`, `backup ok` ; `create-monitoring-role` en `Exited (0)` |
| 13 | Après `make vault-secrets` : `run_make_vault_secrets` dans `/proc/1/environ` du backend | `0` ; `stripe-cli` affiche `Ready!` ; plus d'avertissement. Webhook laissé vide : `1`, et l'avertissement reste |
| 14 | `make deploy` | `Applying migrations... ✓` |
| 15 | `make down`, puis `docker compose up -d --wait vault-agent-db` | `vault`, `vault-init` et l'Agent sont `healthy` |
| 16 | `make down && make`, et comparer `sha256sum /tmpfs/admin_password` dans l'Agent Grafana | Même `Cluster ID`, même empreinte : rien n'a été régénéré |
| 17 | `docker compose exec backend wget -q -T 3 -O- https://vault:8200/v1/sys/health` | `bad address` : le backend ne connaît pas Vault |
| 18 | `docker compose exec vault-init wget -q -T 3 --spider https://www.google.com` | `bad address` : pas d'internet |
| 19 | `docker compose exec vault ls -ln /vault/key-tls`, puis la même chose dans `vault-agent-grafana` | `-r--------`, propriétaire `100` ; puis `No such file or directory` |
| 20 | `docker compose exec vault-init env -u VAULT_CACERT vault status` | `certificate signed by unknown authority` |
| 21 | `docker compose exec vault vault status -address=https://127.0.0.1:8200` | `doesn't contain any IP SANs` : seul le nom `vault` est accepté |
| 22 | `docker compose exec vault-init vault status -address=http://vault:8200` | `Client sent an HTTP request to an HTTPS server` |
| 23 | Le script ci-dessous | `TLSv1.2 refusé`, `TLSv1.3 accepté` |

Pour le test 11, on passe par le réseau parce que, dans le conteneur `db`, le socket et `127.0.0.1` sont en `trust`.

Pour le test 23, on utilise Node, dans l'image du backend :

```bash
for v in TLSv1.2 TLSv1.3; do
  docker run --rm --network transcendence_vault-networks -v transcendence_certif-tls-vault:/c:ro --entrypoint node transcendence-backend -e '
    const v = process.argv[1], ca = require("fs").readFileSync("/c/vault.crt");
    require("tls").connect({ host: "vault", port: 8200, ca, minVersion: v, maxVersion: v })
      .on("secureConnect", function () { console.log(v, "accepté"); this.end(); })
      .on("error", (e) => console.log(v, "refusé", e.code));' $v
done
```

## Ajouter un secret ou un service

**Secret interne.** Dans `vault-init.sh`, l'écrire avec `"$(gen)"`. Si son chemin est nouveau, le donner en lecture aux policies concernées. L'ajouter au template des Agents qui le lisent.

**Secret externe.** Comme un secret interne, mais :
- dans `vault-init.sh`, une fausse valeur qui passe les vérifications du service ;
- dans `vault-secrets.sh`, ajouter `ask`, puis `check NOM "$NOM" <préfixe>`, puis `kv patch` (chemin existant) ou `kv put` (nouveau chemin) ;
- dans `admin.hcl`, le droit d'écrire ce chemin.

Une valeur hors de `[A-Za-z0-9_-]` ne doit pas aller dans `backend.env` : il faut un fichier à part, lu par `cat`.

**Service.**
1. Créer `policies/<service>.hcl` (lecture seule) et `agents/<service>.hcl` (avec `https://` et `ca_cert`).
2. Déclarer le volume `approle-<service>`, monté dans `vault-init`.
3. Ajouter son uid dans le `case` de `vault-init.sh`. Sinon : `Error: no owner for role`.
4. Ajouter le service `vault-agent-<service>` : uid, healthcheck `test -s`, badge et `certif-tls-vault` en `:ro`, réseau `vault-networks`, et `depends_on` sur `vault` et `vault-init` (`service_healthy`).
5. Ajouter son volume `secrets-<service>` en tmpfs, avec le même uid.
6. Dans le service : monter le tmpfs en `:ro`, attendre l'Agent, lire le fichier. Vérifier d'abord que le programme lit vraiment ce fichier (voir le piège Grafana).

Dans tous les cas, **repartir de zéro** : policies, rôles, uid et secrets ne sont écrits qu'au premier lancement.

## Repartir de zéro

La base et Grafana n'appliquent leur mot de passe qu'à la création de leur volume. Réinitialiser Vault seul leur donnerait des mots de passe qu'ils refusent. Il faut donc tout recréer, dans un seul terminal, stack lancée :

```bash
make backup
f=$(ls backups/mydatabase_*.bak | tail -n 1)   # la sauvegarde qu'on vient de faire
make re
make restore file="$f"
make vault-secrets
```

> [!WARNING]
> Toujours donner `file=`. Au démarrage, le service `backup` sauvegarde la base neuve, avant que le backend ait créé ses tables. Après `make re`, la sauvegarde la plus récente est donc vide. Sans `file=`, `make restore` la choisit et efface les données (voir [`disaster-recovery.md`](disaster-recovery.md)).

`make restore` passe par le socket de `db`, sans mot de passe, et demande `yes`. `backups/` est sur la machine : `make re` ne l'efface pas. Les comptes `backup_reader` et `metrics_reader` sont recréés au démarrage, avec les nouveaux mots de passe.

## Mettre à jour une installation existante

- **Les services lisent déjà Vault, en HTTP** : `git pull`, puis `make`. Pas de `make re` : les secrets et la base ne changent pas (testé : même empreinte avant et après). Il faut internet, pour créer le certificat.
- **Les services lisent encore le `.env`** : il faut repartir de zéro. Les anciens badges sont `root 0600`, illisibles par les Agents, et `vault-init` ne les corrige pas. La base a l'ancien mot de passe du `.env`, et les tokens l'ancien TTL.
  1. Lancer `make backup` et `f=…` **avant** le `git pull`.
  2. Faire le `git pull`, puis la suite de [Repartir de zéro](#repartir-de-zéro), dans le même terminal.
  3. Vider son `.env` de ses secrets (voir `.env.example`).

## Pièges connus

- **`/vault/file` a trois sens** : `vault-data` dans `vault`, `key-vault` dans `vault-init`, le `.hcl` dans les Agents.
- **`local node not active`** (500) : une écriture avant que Vault soit actif. D'où l'attente de `HA Mode active`. Le `standby` dans les logs de `vault-init` est normal : il s'affiche juste après le descellement.
- **`wget` refuse notre certificat** : il ne connaît que les autorités du système, et celui de l'image Vault n'a pas d'option pour en ajouter une. Utiliser la CLI `vault`, avec `VAULT_CACERT`.
- **Une option mal écrite dans `config.hcl` n'arrête pas Vault.** Avec `tls_min_verion`, il démarre et accepte TLS 1.2. Vérifier : `docker compose logs vault | grep 'unknown or unsupported'`.
- **Un Agent sans `ca_cert` ou sans le volume du certificat** reste unhealthy : son service ne démarre pas, et `make` échoue.
- **Un Agent ne réécrit pas un fichier identique** : une date ancienne dans `/tmpfs` ne veut pas dire qu'il est en panne.
- **`certif-vault.sh` doit rester exécutable** : sa `command` le lance directement. Sinon : `Permission denied`.
- **`[ /chemin ]` est toujours vrai** : pour tester qu'un fichier existe, écrire `[ -f /chemin ]`.
- **`Error: vault init failed`** en boucle : le témoin manque (init interrompue, ou `key-vault` supprimé). **`Error key lost`** : le témoin existe, mais pas la clé. Dans les deux cas, repartir de zéro.
- **Pas de `set -e` dans `vault-init.sh`** : `vault status` renvoie `2` en fonctionnement normal. Chaque commande a son propre `|| { …; exit 1; }`.
- **`export VAR="$(cmd)"` cache l'échec de `cmd`** : le code de retour est celui d'`export`, donc 0. Écrire `VAR=$(cmd)` seul sur sa ligne, puis tester `[ -n "$VAR" ]` (comme dans `backup.sh`).
- **`$( )` exécute une commande** : une valeur fixe s'écrit entre guillemets, sans `$( )`. `sh -n` ne voit pas l'erreur.
- **Une valeur qui commence par `@`** est lue comme un fichier par la CLI Vault, et `-` comme l'entrée standard. `check()` l'empêche.
- **`kv put` remplace tout le chemin** : pour ajouter une clé, utiliser `kv patch`.
- **Modifier une policy, le `case` ou les TTL ne change rien** sur un Vault déjà initialisé : il faut repartir de zéro.
- **Grafana distroless ignore `__FILE`**, qui est lu par un script shell absent de l'image : le mot de passe reste `admin`. Utiliser `$__file{…}`, écrit `$$__file{…}` dans le compose.
- **`POSTGRES_PASSWORD` et `POSTGRES_PASSWORD_FILE`** ne peuvent pas être fournis ensemble : la base ne démarre pas.
- **Agent en root : `setcap: not found` (127)** : le script d'entrée de l'image Vault le lance en root. Mettre l'Agent en non-root, ou `entrypoint: [ "vault" ]`.
- **`remove_secret_id_file_after_reading` vaut `true` par défaut** : l'Agent effacerait son badge. Il est à `false` partout.
- **tmpfs** : sans `mode`, il est en `1777`. Pas d'espace dans `o:`. La clé `tmpfs:` d'un service ne se partage pas.
- **Deux `template` vers le même fichier** s'écrasent : un fichier, un bloc.
- **`env_template` ne marche pas ici** : il demande que l'Agent lance le programme dans son propre conteneur.
- **`docker compose exec backend` n'a pas les secrets**, car `exec` saute l'entrypoint. Pour déboguer : `sh -c '. /run/secret/backend.env && …'`.
- **Dans le conteneur `db`, le socket et `127.0.0.1` sont en `trust`** : un mot de passe ne s'y teste pas.
- **`make` ne relance pas un conteneur** si seul un fichier monté (script, `.hcl`) a changé : faire `docker compose restart <service>`. Si les volumes ou `command:` changent : `docker compose up -d <service>`.
- **Un bind mount dont la source n'existe pas** crée un dossier vide à ce nom.

## Limites et suite

- **Init interrompue = repartir de zéro** : le root token n'est jamais écrit sur le disque.
- **L'accès à Docker donne tout** : clé de descellement, clé TLS, badges, fichiers rendus.
- **Le certificat n'est pas renouvelé automatiquement**, et rien ne prévient avant son expiration, au bout de 10 ans (voir [Réseau et TLS](#réseau-et-tls)).
- **Seuls les échanges avec Vault sont chiffrés** : le backend parle à Postgres en clair, sur le réseau `default`.
- **Les 7 Agents partagent `vault-networks`** : un Agent piraté joint Vault, mais seulement avec son propre badge.
- **Personne n'administre Vault après l'init** : on ne peut ni révoquer un badge, ni changer une policy, ni activer l'audit. Il n'y a aucun journal d'audit.
- **Secrets en argument de commande**, donc lisibles dans `/proc/<pid>/cmdline` par **tout utilisateur de la machine**, sans Docker, et par `node-exporter`, qui monte l'hôte :
  - la clé de descellement (`unseal`) ;
  - les secrets externes et le badge `admin`, pendant `make vault-secrets` ;
  - les mots de passe `-v` de `psql`.

  La fenêtre est courte. La correction serait de passer par l'entrée standard (`KEY=-`) ou par `@fichier`.
- **Le rôle `admin` peut remplacer `JWT_SECRET`**, et donc forger un JWT. Une écriture directe avec son badge échappe à `check()`, et une valeur piégée s'exécuterait dans le backend. Le badge n'est que dans `vault-init`, qui a déjà la clé.
- **Le backend se connecte à Postgres en superuser** : le mot de passe de `secret/db` ouvre toute l'instance.
- **Les secrets du backend et de `stripe-cli`** sont dans `/proc/1/environ`, et `stripe listen` affiche le `whsec_` dans ses logs.
- **Les mots de passe internes, Grafana compris, ne changent pas** sans repartir de zéro. Un reset dans Grafana le désynchronise de Vault.
- **Les `secret_id` n'expirent pas** et n'ont pas de limite d'usage.
- **`make vault-secrets`** redemande la clé Stripe et le secret 42 à chaque fois (seul le webhook peut être vide), et coupe le backend quelques secondes. Sur un `Ctrl-C`, le token `admin` n'est pas révoqué : il expire en 15 min.
- **Avec le profil `stripe`**, `stripe-cli` redémarre en boucle tant que les vraies clés ne sont pas saisies.
- **Les Agents ajoutent 7 conteneurs**, et celui de `create-monitoring-role` reste allumé.
- **Vault reste scellé** environ 10 s après un redémarrage de `vault`.
- **`vault-data` n'est pas sauvegardé** par `make backup`.
