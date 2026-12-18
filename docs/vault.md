# Vault : le coffre à secrets

Ce document explique comment Vault est installé, initialisé et descellé, comment les secrets y sont rangés, comment chaque service s'identifie et lit ses secrets, et comment vérifier que tout fonctionne.

Aucun service ne lit plus de secret dans le `.env` : chacun récupère les siens dans Vault, par son propre Vault Agent. Le `.env` ne contient plus que de la configuration.

Toutes les commandes se lancent à la racine du projet.

## Vue d'ensemble

```mermaid
flowchart LR
    human((humain)) -->|make vault-secrets<br/>rôle admin| init
    init[vault-init<br/>initialise, configure,<br/>génère, redescelle] -->|HTTP :8200| vault[vault<br/>mode serveur]
    vault --> data[(vault-data<br/>données chiffrées)]
    init --> key[(key-vault<br/>clé de descellement<br/>+ fichier témoin)]
    init --> approle[(approle-*<br/>role_id + secret_id<br/>un volume par rôle)]
    approle -->|lecture seule| agent[vault-agent-*<br/>un par service]
    agent -->|login AppRole<br/>+ lecture| vault
    agent -->|écrit| tmpfs[(secrets-*<br/>tmpfs, en RAM)]
    tmpfs -->|lecture seule| svc[service]
```

- **vault** est le serveur, en mode serveur (pas en mode dev). Il range ses données, chiffrées, dans le volume `vault-data` (stockage `raft`). Aucun port n'est publié : les conteneurs le joignent sur `http://vault:8200`. L'interface web est activée (`ui = true`). Avec Docker rootless ou Docker Desktop, elle est injoignable depuis la machine. Avec Docker rootful sous Linux, la machine peut joindre directement l'adresse IP du conteneur.
- **vault-init** est un petit conteneur, avec la même image. Il lance `scripts/vault/vault-init.sh`. Au premier lancement, il initialise et configure Vault, puis génère les secrets internes. Ensuite, il reste allumé et redescelle Vault si besoin. `make vault-secrets` tourne aussi dans ce conteneur.
- **vault-agent-&lt;service&gt;** : un Vault Agent par service. Il se connecte avec le badge du service, lit ses secrets, et les écrit dans un fichier en RAM que le service lit. Voir [Comment les services lisent leurs secrets](#comment-les-services-lisent-leurs-secrets).

**Scellé ou descellé ?** Au démarrage, Vault est scellé : il a ses données, mais pas la clé pour les déchiffrer. Le descellement lui donne cette clé, qu'il garde en mémoire. Chaque redémarrage du conteneur `vault` le rescelle.

| Volume | Monté par | Contenu |
|---|---|---|
| `vault-data` | `vault`, sur `/vault/file` | Les données de Vault, chiffrées |
| `key-vault` | `vault-init`, sur `/vault/file` | La clé de descellement (`.key_unseal`) et le fichier témoin (`cookie_file`) |
| `approle-<service>` (7 volumes) | `vault-init`, sur `/vault/approle/<service>`, et l'Agent du service, en lecture seule | Le `role_id` et le `secret_id` du service : son badge |
| `approle-admin` | `vault-init` seulement, sur `/vault/approle/admin` | Le `role_id` et le `secret_id` du rôle `admin` |
| `secrets-<service>` (7 volumes, en RAM) | L'Agent du service sur `/tmpfs`, et le service en lecture seule | Les secrets du service, rendus par l'Agent |

## Les fichiers

| Fichier | Rôle |
|---|---|
| `infra/vault/config.hcl` | Configuration du serveur : stockage `raft`, écoute HTTP sur le port 8200, `disable_mlock` |
| `scripts/vault/vault-init.sh` | Initialisation, descellement, KV, policies, AppRole, propriétaire des badges, génération des secrets internes et des fausses clés externes |
| `scripts/vault/vault-secrets.sh` | Saisie des secrets externes, lancé par `make vault-secrets` |
| `infra/vault/policies/*.hcl` | Une policy par rôle : une par service, plus `admin` |
| `infra/vault/agents/*.hcl` | La configuration de l'Agent de chaque service : son badge et ses templates |
| `scripts/vault/entrypoint_backend.sh` | Charge `backend.env`, puis lance la commande du backend |
| `scripts/vault/entrypoint_stripe-cli.sh` | Exporte `STRIPE_API_KEY`, puis lance `stripe` |
| `docker-compose.yml` | `vault`, `vault-init`, les 7 Agents, leurs volumes, et les services qui lisent leurs secrets |
| `Makefile` | `vault-secrets` (saisie puis redémarrage), `PRISMA` (construit `DATABASE_URL`), l'avertissement des fausses clés |
| `.env.example` | La configuration seulement. Plus aucun secret |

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
8. Pour chaque fichier de `infra/vault/policies/` : la policy, le rôle AppRole du même nom (avec `token_ttl=15m` et `token_max_ttl=1h`), puis le `role_id` et le `secret_id`, écrits dans le volume `approle-<nom>`. Enfin, ces deux fichiers sont donnés (`chown`) à l'uid de l'Agent du service (voir [Les uid](#les-uid)).
9. Génération des secrets internes, et écriture de fausses valeurs pour les secrets externes (voir [Les secrets](#les-secrets)).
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

Les secrets ne sont donc générés qu'une fois. Après un `make down && make`, chaque Agent relit les mêmes valeurs dans Vault.

### La boucle de descellement

Toutes les 10 s, `vault-init` lance `vault status`. S'il renvoie `2` (scellé), il descelle Vault avec la clé du fichier.

| Code de `vault status` | Sens |
|---|---|
| 0 | Descellé |
| 1 | Erreur (Vault injoignable) |
| 2 | Scellé |

### Ordre de démarrage

`vault-init` attend que `vault` soit **démarré** (`service_started`), pas **healthy**. Le healthcheck de `vault` interroge `/v1/sys/health`, qui ne répond `200` qu'une fois Vault initialisé, descellé et actif. Or c'est `vault-init` qui l'initialise et le descelle : attendre `service_healthy` bloquerait tout.

`vault-init` a son propre healthcheck : `test -f /vault/file/cookie_file && vault status`. Il ne passe qu'une fois la configuration **finie** (le fichier témoin est écrit en dernier) et Vault descellé.

Chaque Agent attend que `vault` **et** `vault-init` soient healthy. Sans `vault-init`, un Agent démarrerait dès que Vault est descellé, avant que son rôle et ses secrets existent. Et un service lancé seul (`docker compose run --rm backend npm test` sur une stack arrêtée) démarrerait `vault` sans `vault-init` : Vault resterait scellé. Avec cette dépendance, démarrer un service tire toute la chaîne : service → son Agent → `vault-init` → `vault`.

Chaque service attend que son Agent soit healthy : son healthcheck vérifie que les fichiers rendus existent et ne sont pas vides (`test -s`).

`make` lance `docker compose up --wait`, qui attend que tout soit healthy. Quand `make` se termine sans erreur, Vault est descellé et configuré, et chaque service a ses secrets.

**Le délai.** Le healthcheck de `vault` a un `start_period` de 30 s : pendant ce temps, ses échecs ne comptent pas. Ensuite, 10 échecs de suite, à 5 s d'intervalle, rendent `vault` unhealthy. Vault a donc environ 80 s pour s'initialiser, se desceller et devenir actif. Ce délai ne ralentit pas un démarrage normal : le healthcheck tourne aussi pendant le `start_period`, et un premier succès rend `vault` healthy tout de suite.

`db` a aussi un `start_period` de 30 s. Au premier lancement, Postgres crée la base (`initdb`), puis redémarre : sur un disque lent, ça prend presque une minute.

`vault-init` a un `start_period` de 60 s, pour laisser le temps à la première configuration.

**Si le délai est dépassé**, `make` s'arrête avec `container transcendence-vault-1 is unhealthy` (ou `vault-init`). Tout ce qui dépend de Vault ne démarre pas : les Agents, puis `db`, `backend`, `nginx`, `grafana`, `backup`, `postgres-exporter`, `stripe-cli`. Seuls les services sans secret tournent (`frontend`, `prometheus`, `mailpit`, `node-exporter`). Regarder `docker compose logs vault-init`. C'est voulu : si la configuration plante, `make` le signale tout de suite au lieu de réussir en silence.

## Les secrets

Il y a deux sortes de secrets :

- **Les secrets internes** ne servent qu'entre nos services. Personne n'a besoin de les choisir : `vault-init` les génère au premier lancement.
- **Les secrets externes** sont créés ailleurs, par Stripe ou par l'intra 42. On ne peut pas les générer. Au premier lancement, `vault-init` écrit de fausses valeurs, puis on saisit les vraies avec `make vault-secrets`.

| Chemin | Clés | Origine |
|---|---|---|
| `secret/db` | `POSTGRES_PASSWORD` | Généré par `vault-init` |
| `secret/backup` | `BACKUP_DB_PASSWORD` | Généré par `vault-init` |
| `secret/metrics-db` | `METRICS_DB_PASSWORD` | Généré par `vault-init` |
| `secret/grafana` | `GRAFANA_ADMIN_PASSWORD` | Généré par `vault-init` |
| `secret/backend` | `JWT_SECRET`, `OAUTH_PENDING_SECRET` | Généré par `vault-init` |
| `secret/backend` | `FORTY_TWO_SECRET`, `STRIPE_WEBHOOK_SECRET` | Fausse valeur au premier lancement, puis saisi avec `make vault-secrets` |
| `secret/stripe` | `STRIPE_SECRET_KEY` | Fausse valeur au premier lancement, puis saisi avec `make vault-secrets` |

Le reste du `.env` (`POSTGRES_USER`, les URL, `FORTY_TWO_UID`, la clé publique Stripe…) est de la configuration, pas un secret.

### La génération

```sh
gen() { head -c 32 /dev/urandom | base64 | tr -d '/+=\n'; }
```

- `head -c 32 /dev/urandom` : 32 octets aléatoires (256 bits), fournis par le noyau.
- `base64` : les transforme en texte.
- `tr -d '/+=\n'` : enlève les caractères qui posent problème dans une URL comme `DATABASE_URL`, et le retour à la ligne. Il reste environ 42 caractères.

### Les fausses clés du premier lancement

Le backend refuse de démarrer sans ses clés. `backend/src/auth/oauth/forty-two/forty-two.config.ts` vérifie que `FORTY_TWO_SECRET` n'est pas vide. `backend/src/payments/stripe.config.ts` vérifie même les préfixes `sk_test_` et `whsec_`. Sans valeur dans Vault, son Agent attendrait, et ni le backend ni nginx ne démarreraient.

`vault-init` écrit donc des valeurs qui passent ces vérifications et disent quoi faire :

| Clé | Fausse valeur |
|---|---|
| `STRIPE_SECRET_KEY` | `sk_test_run_make_vault_secrets` |
| `STRIPE_WEBHOOK_SECRET` | `whsec_run_make_vault_secrets_<aléatoire>` |
| `FORTY_TWO_SECRET` | `run_make_vault_secrets` |

**Pourquoi une partie aléatoire pour le webhook ?** Le backend se sert de `STRIPE_WEBHOOK_SECRET` pour **vérifier** la signature des webhooks. Avec une valeur fixe, écrite dans le repo, n'importe qui pourrait signer un faux `payment_intent.succeeded` et confirmer une réservation sans payer. La fin `$(gen)` rend la valeur inconnue. Les deux autres fausses clés servent à **appeler** Stripe et 42, qui les refusent : les connaître ne donne rien.

Le site démarre, mais la connexion 42 et les paiements ne marchent pas. Avec le profil `stripe`, `stripe-cli` redémarre en boucle (`401 Invalid API Key`) jusqu'à `make vault-secrets`. Tant que le backend a une de ces valeurs, `make` et `make vault-secrets` finissent par :

```
⚠️  Stripe and 42 keys are placeholders: run 'make vault-secrets'
```

### Le mot de passe Grafana

Il est généré par `vault-init`, comme un secret interne : personne ne le choisit. Pour le lire :

```bash
docker compose exec vault-agent-grafana cat /tmpfs/admin_password
```

Il faut l'accès à Docker. L'utilisateur est `GRAFANA_ADMIN_USER`, dans le `.env`.

### `make vault-secrets`

```bash
make vault-secrets
```

Le script demande les 3 secrets externes, un par un. Ce qu'on tape ne s'affiche pas. Le webhook peut être laissé vide (voir [Obtenir le `STRIPE_WEBHOOK_SECRET`](#obtenir-le-stripe_webhook_secret)). Il se connecte ensuite avec le rôle `admin`, écrit les secrets, puis révoque son token.

Ensuite, la cible du Makefile arrête le backend, `stripe-cli` et leurs deux Agents, puis relance `docker compose up -d --wait`. Les Agents réécrivent les fichiers avec les nouvelles valeurs, et le backend les recharge (voir [Pièges connus](#pièges-connus) : un Agent ne relit le KV que toutes les 5 minutes). `stripe-cli` n'est relancé que si `COMPOSE_PROFILES=stripe` est dans le `.env`. Sinon : `docker compose --profile stripe up -d stripe-cli`. Enfin, la cible fait la même vérification que `make` : l'avertissement s'affiche s'il reste une fausse clé.

À lancer :

- une fois, après le premier lancement ;
- de nouveau si une clé change ;
- de nouveau après être [reparti de zéro](#repartir-de-zéro).

`make` ne le lance pas : le démarrage reste une seule commande, sans saisie. La CI tourne donc avec les fausses clés.

- **Saisie masquée** : la fonction `ask()` coupe l'écho du terminal (`stty -echo`) pendant la saisie. La question s'affiche sur la sortie d'erreur, car la sortie standard est capturée par `$(ask ...)`.
- **Valeurs vérifiées** : la fonction `check()` refuse une valeur qui n'a pas le bon préfixe (`sk_test_`, `whsec_`, `s-s4t2ud-`) ou qui contient un caractère hors de `[A-Za-z0-9_-]`. Le script s'arrête avant de se connecter, donc avant d'écrire quoi que ce soit. Seul le webhook peut être vide : il n'est alors pas vérifié. Deux raisons :
  - une clé invalide (`pk_test_…` collée à la place de `sk_test_…`) ferait planter le backend en boucle, donc tout le site ;
  - `backend.env` est chargé par `sh` (voir [Service par service](#service-par-service)). Un `"`, un `$` ou un backtick dans une valeur deviendrait du code, exécuté en root dans le backend.
- **Espaces gardés** : `IFS= read -r` lit la valeur telle quelle. Sans `IFS=`, `read` supprimerait les espaces en début et en fin de valeur. Un espace est ensuite refusé par `check()`.
- **Erreur d'écriture** : le script révoque son token avant de s'arrêter.
- **`put` ou `patch`** : `secret/stripe` est écrit avec `kv put`, qui remplace tout le chemin : il n'a qu'une clé. `secret/backend` est complété avec `kv patch`, qui modifie des clés sans toucher aux autres : un `put` effacerait `JWT_SECRET` et `OAUTH_PENDING_SECRET`. Si le webhook est laissé vide, il n'est pas passé au `patch` : Vault garde la fausse valeur, sans que `admin` ait besoin de la lire.
- **Versions** : chaque écriture crée une nouvelle version du chemin (KV v2). La version 1 contient les fausses clés. Après un premier `make vault-secrets`, `secret/stripe` et `secret/backend` sont en version 2.
- **Pas de `-T`** pour la saisie : `-T` empêche Docker de donner un terminal au conteneur, et `stty` en a besoin. La saisie ne passe pas non plus par `spin`, qui envoie la sortie dans un fichier : les questions ne s'afficheraient pas. Seul le redémarrage passe par `spin`.

### Obtenir le `STRIPE_WEBHOOK_SECRET`

**Cas normal : l'équipe l'a déjà.** Le secret reste le même tant que la clé API ne change pas (voir `docs/payments.md`). Il se saisit donc avec les deux autres clés, en une seule passe. Il se range avec elles, dans le gestionnaire de mots de passe de l'équipe, pas dans le `.env`.

**Première fois, ou nouvelle clé API.** Le `whsec_…` est affiché par `stripe listen`, dans les logs de `stripe-cli`. Mais `stripe-cli` ne démarre qu'avec une vraie `sk_test_` dans Vault. Il faut donc deux passes :

1. `make vault-secrets` avec la vraie `STRIPE_SECRET_KEY` et le vrai `FORTY_TWO_SECRET`, en laissant le webhook **vide**. Vault garde la fausse valeur de `vault-init`, et l'avertissement reste affiché.
2. Lire le vrai secret : `docker compose logs stripe-cli | grep -o 'whsec_[A-Za-z0-9]*'`. Si le profil `stripe` n'est pas dans le `.env`, lancer d'abord `docker compose --profile stripe up -d stripe-cli`.
3. `make vault-secrets` de nouveau, avec les 3 vraies valeurs. L'avertissement disparaît.

**Pourquoi un webhook vide, et pas une valeur provisoire ?** Une valeur provisoire écrite dans la doc, comme `whsec_provisoire`, serait connue de tous. Si on oubliait la 3e étape, le backend vérifierait les signatures avec elle, et n'importe qui pourrait confirmer une réservation sans payer. L'avertissement ne la repérerait pas non plus : il ne cherche que `run_make_vault_secrets`. La fausse valeur de `vault-init`, elle, est aléatoire, et elle déclenche l'avertissement.

## Policies et AppRole

Les trois étages :

- **Les chemins du KV** sont les tiroirs où sont rangés les secrets.
- **Les policies** disent quels tiroirs chaque rôle peut ouvrir. C'est là que se décident les droits.
- **AppRole** vérifie l'identité d'un service et lui remet un token qui porte sa policy.

Un Agent se connecte avec le `role_id` (l'identifiant) et le `secret_id` (le mot de passe) de son service. Il reçoit un token avec la policy du service, plus la policy `default` de Vault. Ce token vit 15 minutes. L'Agent le renouvelle tout seul, jusqu'à 1 heure. Ensuite, il se reconnecte avec le badge.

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
| `admin` | Écrit dans `secret/stripe` et `secret/backend` (`create`, `update`, `patch`), **sans pouvoir lire** |

Deux règles de nommage :

- **Un fichier de policy porte le nom de son rôle.** Le script s'en sert pour créer le rôle AppRole et choisir le volume `approle-<nom>`.
- **Un chemin porte le nom d'un groupe de secrets**, lus par exactement les mêmes services. Par exemple, la clé Stripe est lue par `backend` et `stripe-cli` : elle a son propre chemin, `secret/stripe`. Sinon, `stripe-cli` devrait lire `secret/backend`, et verrait aussi le `JWT_SECRET`.

Avec le KV v2, les données sont sous `secret/data/`. Dans les fichiers `.hcl`, on écrit donc `secret/data/grafana`, alors que la commande `vault kv get secret/grafana` cache ce `data/`.

## Comment les services lisent leurs secrets

### Le Vault Agent

Vault ne fait que répondre à des demandes : il n'envoie jamais rien de lui-même. Quelqu'un doit se connecter, demander les secrets, puis les donner au programme dans un format qu'il comprend. C'est le rôle du Vault Agent : le même binaire que Vault, lancé avec `vault agent -config=...`.

Chaque service a son Agent, `vault-agent-<service>`, configuré par `infra/vault/agents/<service>.hcl`. Exemple avec Grafana :

```hcl
vault {
  address = "http://vault:8200"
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

- `auto_auth` : l'Agent se connecte avec le badge du service, monté en lecture seule.
- `template` : un texte à trous. L'Agent remplit les `{{ ... }}` avec les secrets lus dans Vault, puis écrit le résultat dans `destination`.
- Un Agent peut avoir plusieurs blocs `template`, un par fichier. Pour plusieurs lignes dans un seul fichier, on utilise un heredoc (`contents = <<EOT ... EOT`), avec plusieurs `with secret` à la suite.

Le service ne parle jamais à Vault, et ne voit jamais son badge : `approle-<service>` n'est monté que dans son Agent.

### Le volume en RAM

L'Agent et son service partagent un volume nommé, stocké en RAM :

```yaml
  secrets-grafana:
    driver_opts:
      type: tmpfs
      device: tmpfs
      o: uid=472,mode=0700
```

- `type` et `device` : un tmpfs. Rien n'est écrit sur le disque, et le contenu disparaît quand plus aucun conteneur ne l'utilise.
- `uid` : le dossier appartient à l'uid de l'Agent, qui doit y écrire.
- `mode=0700` : seul ce propriétaire y a accès. Sans `mode`, un tmpfs est en `1777` : tout le monde lit tout.

L'Agent le monte sur `/tmpfs`, le service en lecture seule. Les fichiers rendus sont en `0400`.

### Service par service

| Service | uid de l'Agent | Fichier rendu | Monté dans le service sur | Comment le service le lit |
|---|---|---|---|---|
| `db` | 70 | `db_password` | `/run/secret` | `POSTGRES_PASSWORD_FILE`, lu par le script d'entrée de Postgres |
| `create-monitoring-role` | 100 | `db_password`, `metrics_db_password` | `/run/secrets` | `cat`, dans `scripts/db/create-monitoring-role.sh` |
| `postgres-exporter` | 65534 | `db_metrics_password` | `/run/secrets` | L'option `--datasource.pass-file` |
| `backup` | `HOST_UID` | `db_password`, `backup_db_password` | `/run/secrets` | `cat`, dans `scripts/db/backup.sh` |
| `grafana` | 472 | `admin_password` | `/run/secrets` | `GF_SECURITY_ADMIN_PASSWORD=$__file{/run/secrets/admin_password}` |
| `backend` | 100 | `backend.env` | `/run/secret` | `scripts/vault/entrypoint_backend.sh` |
| `stripe-cli` | 100 | `stripe_api_key` | `/run/secret` | `scripts/vault/entrypoint_stripe-cli.sh` |

**Le backend** lit `process.env`, pas des fichiers. Son Agent écrit donc un fichier de variables, `backend.env` :

```sh
export JWT_SECRET="..."
export OAUTH_PENDING_SECRET="..."
export FORTY_TWO_SECRET="..."
export STRIPE_WEBHOOK_SECRET="..."
export STRIPE_SECRET_KEY="..."
export DATABASE_URL="postgresql://<POSTGRES_USER>:<POSTGRES_PASSWORD>@db:5432/<POSTGRES_DB>"
```

`DATABASE_URL` est assemblée par le template : le mot de passe vient de `secret/db`, l'utilisateur et la base viennent de l'`environment` de l'Agent, avec la fonction `{{ env "POSTGRES_USER" }}`.

L'entrypoint du backend charge ce fichier avec `.`, puis lance la commande reçue avec `exec "$@"`. Charger un fichier avec `.`, c'est l'**exécuter** : les valeurs ne doivent contenir ni `"`, ni `$`, ni backtick. Les secrets générés n'ont que `[A-Za-z0-9]`, et `make vault-secrets` refuse tout autre caractère (voir [`make vault-secrets`](#make-vault-secrets)). Comme c'est un `entrypoint`, il tourne aussi avec `docker compose run --rm backend npm test` : les tests de la CI ont leurs secrets. Un `entrypoint` dans le compose efface le `CMD` du Dockerfile : le `command` du service le répète donc.

**`stripe-cli`** ne lit sa clé que dans `--api-key` ou `STRIPE_API_KEY`. Son entrypoint exporte `STRIPE_API_KEY` depuis le fichier, puis lance `exec stripe "$@"`. Le `stripe` est remis devant, car l'image lançait `/bin/stripe` et le `command` commence par `listen`. Son Agent a le même `profile` que lui (`stripe`) : il ne tourne que si `stripe-cli` tourne.

### Les uid

La règle : **l'Agent tourne avec l'uid de son service**. `vault-init` donne le badge à cet uid (le `case` sur `$NAME_POLICY`), et le tmpfs lui appartient.

Exception : si le service tourne en root (`backend`, `stripe-cli`, `create-monitoring-role`), l'Agent tourne en `100`, l'utilisateur `vault` de l'image. Le service, en root, lit quand même les fichiers : root lit tout.

`backup` tourne en `HOST_UID`, fixé par le Makefile : `0` en rootless, `id -u` sinon. Son Agent prend le même uid, avec `entrypoint: [ "vault" ]` (voir [Pièges connus](#pièges-connus), `setcap`). `vault-init` reçoit `HOST_UID` avec le même défaut que `backup`, `${HOST_UID:-1000}`.

**Lancer la stack avec `make`, pas avec `docker compose up` directement.** Le badge de `backup` est donné à `HOST_UID` une seule fois, au premier lancement, et le tmpfs garde cet uid. Un `docker compose up` lancé à la main n'a pas `HOST_UID` : il prend `1000`. Sous rootless (`0`), l'Agent de `backup` ne peut alors plus lire son badge, et le `--wait` échoue.

`admin` reste à root : seul `vault-init` l'utilise.

### Prisma sur la machine

`make migrate`, `make studio`, `make deploy` et `make generate` lancent Prisma **sur la machine**, pas dans un conteneur. `backend/prisma7.config.ts` charge `../.env`, qui n'a plus de `DATABASE_URL`.

La variable `PRISMA` du Makefile la construit donc avant chaque commande :

```make
DB_URL = postgresql://$$(grep '^POSTGRES_USER=' .env | cut -d'=' -f2-):$$($(COMPOSE) exec -T vault-agent-db cat /tmpfs/db_password)@127.0.0.1:5432/$$(grep '^POSTGRES_DB=' .env | cut -d'=' -f2-)
PRISMA = export DATABASE_URL="$(DB_URL)" && cd $(BACKDIR) && npx prisma
```

Le mot de passe est lu dans l'Agent de `db`. `dotenv` ne remplace pas une variable déjà définie : la nôtre gagne.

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
| **Rôle AppRole `admin`, en écriture seule, sur ses 2 chemins** | Si ses identifiants sont volés, aucun secret n'est lisible directement | Il peut quand même remplacer les secrets de ces 2 chemins, `JWT_SECRET` compris (voir [Limites et suite](#limites-et-suite)) |

Son volume `approle-admin` n'est monté que dans `vault-init`, qui détient déjà la clé de descellement : il n'ajoute pas de nouvelle cible.

**Secrets internes générés par `vault-init`.** Personne ne les choisit : pas de mot de passe faible, pas de valeur par défaut oubliée. Ils vont de `/dev/urandom` à Vault sans passer par un fichier.

**Secrets externes saisis au clavier.** Les lire dans le `.env` obligerait à garder ce fichier rempli de secrets, ce que Vault doit justement éviter. La saisie masquée ne laisse de trace ni à l'écran, ni dans l'historique du shell, contrairement à `make vault-secrets STRIPE_SECRET_KEY=...`.

**Secrets externes vérifiés à la saisie.** Un audit a montré qu'une valeur avec `"` ou `$(...)` s'exécutait dans le backend, à cause du `.` de son entrypoint. Deux corrections étaient possibles :

| Option | Avantage | Problème |
|---|---|---|
| Un fichier par secret, lu par `cat` dans l'entrypoint (comme `stripe-cli`) | Plus aucune valeur n'est exécutée, d'où qu'elle vienne | Un template, un fichier et une ligne d'entrypoint par secret : 6 secrets à reprendre |
| **`check()` dans `vault-secrets.sh` : bon préfixe, caractères `[A-Za-z0-9_-]`** | Quelques lignes. Attrape aussi les clés invalides qui feraient planter le backend | Une écriture directe avec le badge `admin`, sans passer par le script, n'est pas vérifiée |
| Échapper les valeurs dans le template | Le fichier reste unique | Échapper pour `sh` dans un template Go est fragile : une erreur réouvre la faille |

Le badge `admin` n'est monté que dans `vault-init`, qui a déjà la clé de descellement : la limite restante est acceptée.

**`vault-init` tourne en root dans son conteneur** (`user: "0:0"`). L'image tourne par défaut avec l'utilisateur `vault` (uid 100), et Docker crée au nom de root les dossiers de montage qui n'existent pas dans l'image : `vault` ne pourrait pas y écrire. Être root dans ce conteneur ajoute peu de risque : il détient déjà la clé de descellement et, au premier lancement, le root token. Il n'expose aucun port. Root lui permet aussi de donner chaque badge à l'uid de son Agent.

**Un volume par service pour le secret zéro.** Le `role_id` et le `secret_id` sont le « secret zéro » : le premier identifiant, qu'on ne peut pas ranger dans Vault, car il sert justement à s'y connecter. Avec un seul volume partagé, un service piraté lirait les identifiants des autres, se connecterait à leur place et recevrait leur policy. Avec un volume par service, chacun ne voit que les siens.

**Le fichier témoin.** Il est écrit à la toute fin de la configuration. Sans lui, une initialisation interrompue donnerait un Vault descellé et healthy, mais vide, sans aucune erreur visible.

**Mode serveur et `raft`.** Le mode dev garde tout en mémoire et démarre déjà descellé : il ne convient qu'aux essais. `disable_mlock = true` suit la doc de Vault, qui le recommande fortement avec le stockage `raft`.

**Pourquoi Vault, si Compose sait déjà limiter les variables par service ?** `environment:` limite qui reçoit quoi, mais les secrets restent en clair dans le `.env` et dans `docker inspect`. Dans Vault, les secrets sont chiffrés sur le disque, chaque service n'obtient que ses chemins, et un token expire au bout de 15 minutes, 1 heure au plus. `docker inspect` ne montre plus que des chemins de fichiers.

**Vault Agent, pas un script d'entrée.** Trois options existaient pour qu'un service lise ses secrets :

| Option | Avantage | Problème |
|---|---|---|
| Script d'entrée : le service se connecte lui-même avec AppRole | Pas de conteneur en plus | Demande un shell dans chaque image. `grafana/grafana:13.2.5-distroless` n'en a pas (`exec: "sh": executable file not found`). Et le service verrait son badge |
| Le programme lit Vault lui-même (bibliothèque, ou le provider Vault de Grafana) | Pas de fichier intermédiaire | Impossible pour Postgres ou Grafana, dont on ne change pas le code. Le provider Vault de Grafana est réservé à la version Enterprise |
| **Un Vault Agent écrit des fichiers, que le service lit** | Marche avec toutes les images. Le service ne voit jamais son badge | Un conteneur de plus par service |

**Un Agent par service.** Un seul Agent pour tous devrait monter tous les badges : une cible parfaite. Un Agent par service garde le choix « un volume par service » du badge.

**Un volume nommé en RAM.** Plusieurs options existaient pour partager le fichier :

| Option | Problème |
|---|---|
| Un volume nommé classique | Les secrets sont écrits en clair sur le disque, et y restent après l'arrêt |
| La clé `tmpfs:` d'un service | Elle appartient à un seul conteneur : on ne peut pas la partager entre l'Agent et le service |
| Les `secrets:` de Compose | Ils viennent d'un fichier ou d'une variable de la machine, lus **avant** le démarrage. Nos secrets n'arrivent qu'après, par l'Agent |
| **Un volume nommé `tmpfs`, via `driver_opts`** | Aucun : partagé, en RAM, vidé quand plus aucun conteneur ne l'utilise |

**L'Agent tourne avec l'uid de son service : le principe du moindre privilège.** Un Agent root aurait accès à tout son conteneur, et ses fichiers devraient être lisibles par tous pour que le service les lise. Les images de Grafana (`472`) et de postgres-exporter (`nobody`) ont choisi un utilisateur sans droits : on adapte nos fichiers à elles, pas l'inverse.

**Grafana garde un login, avec un mot de passe généré.** L'accès anonyme (rôle `Viewer`) évitait le mot de passe, mais le sujet demande « Secure access to Grafana ». Et le port `127.0.0.1:3001` ne protège que de l'extérieur : les autres conteneurs joignent `grafana:3000` directement. Un humain qui a besoin du mot de passe le lit avec `docker compose exec` : il a déjà accès à tout.

**Des fausses clés au premier lancement.** Les secrets externes ne peuvent pas être générés. Trois options existaient :

| Option | Problème |
|---|---|
| Le backend attend `make vault-secrets` | Sans backend, nginx ne démarre pas : `make` échoue au premier lancement |
| `make` demande les clés avant de tout démarrer | Le Makefile devient bien plus compliqué. Et sans terminal, ça bloque : la CI lance `docker compose up --wait` sans personne pour taper |
| **`vault-init` écrit des fausses clés, `make vault-secrets` les remplace** | La connexion 42 et les paiements ne marchent pas tant que les vraies clés ne sont pas saisies |

C'était déjà le cas avant Vault : le backend démarrait avec les valeurs du `.env.example`. Choix validé par l'équipe.

**TTL : 15 minutes, 1 heure au plus.** Un token volé expire vite. L'Agent renouvelle le sien tout seul, puis se reconnecte avec son badge : un TTL court ne le gêne pas. Testé en vrai : au bout d'1 heure, les Agents se reconnectent avec leur badge (`re-authenticating … authentication successful`). `admin` a la même règle : son token ne vit que quelques secondes, et `vault-secrets.sh` le révoque, même si une écriture échoue. Sur un `Ctrl-C`, il n'est pas révoqué : il expire en 15 minutes.

**`env_file` retiré.** Avec `env_file: .env`, un ancien `.env` encore rempli de secrets les injecterait dans le conteneur, visibles dans `docker inspect`. Chaque service liste donc sa configuration dans `environment`.

**Prisma garde sa place sur la machine.** Le lancer dans le conteneur du backend aurait donné `DATABASE_URL` sans effort. Mais `migrate dev` écrirait alors les nouvelles migrations dans le conteneur, et elles n'arriveraient jamais dans le repo. Le Makefile construit donc l'URL (voir [Prisma sur la machine](#prisma-sur-la-machine)).

## Fonctionne en root et en rootless

Testé avec Docker Desktop (Mac) et avec Docker rootless (PC de l'école).

- Tous les volumes écrits par un conteneur sont des **volumes nommés**. En rootless, Docker les range dans son propre dossier de données (sur les PC de l'école : `/goinfre`), pas dans `/home`. Aucun fichier n'est créé dans le repo.
- Les bind mounts (`config.hcl`, les scripts, les policies, les configs des Agents) sont en lecture seule.
- En rootless, le root du conteneur `vault-init` correspond à l'utilisateur qui lance Docker.
- Le `uid` des volumes tmpfs est celui vu dans le conteneur. En rootless, Docker le traduit tout seul : `/proc/mounts` affiche un uid de la machine, `ls -ln` affiche bien `472`.
- `disable_mlock = true` : Vault n'a pas besoin de la capability `IPC_LOCK`.

## Vérifier que tout fonctionne

### 1. Le premier démarrage

Repartir de zéro (voir [Repartir de zéro](#repartir-de-zéro)), puis :

```bash
make
docker compose logs vault-init
docker compose exec vault vault status; echo "code=$?"
```

**Vérification :** dans les logs, dans cet ordre :

- le statut de Vault, avec `HA Mode standby` ;
- souvent, une ligne `wget: server returned error: HTTP/1.1 429 Too Many Requests`. Ce n'est pas une erreur : c'est l'attente que Vault devienne actif ;
- un `Success!` pour le KV, pour AppRole, puis pour chaque policy et chaque rôle, `admin` compris ;
- 6 blocs `Secret Path` : `secret/data/db`, `secret/data/backup`, `secret/data/metrics-db`, `secret/data/grafana`, `secret/data/backend`, `secret/data/stripe` ;
- enfin, `Success! Revoked token`.

Aucune clé, aucun token, aucune valeur de secret n'apparaît. Le statut affiche `Initialized true`, `Sealed false`, et `code=0`. `make` finit par l'avertissement des fausses clés.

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
docker compose exec vault-agent-grafana sha256sum /tmpfs/admin_password
make down && make
docker compose exec vault vault status | grep 'Cluster ID'
docker compose exec vault-agent-grafana sha256sum /tmpfs/admin_password
```

**Vérification :** le même `Cluster ID` avant et après. Une nouvelle initialisation aurait créé un nouveau cluster, avec un autre ID. La même empreinte du mot de passe Grafana : le tmpfs a été vidé, mais l'Agent a relu la même valeur dans Vault.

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
| `kv get secret/grafana` | Le mot de passe généré | Autorisé |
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

**Vérification :** 3 questions, et ce qu'on tape ne s'affiche pas. Puis 2 blocs `Secret Path` : `secret/data/stripe` et `secret/data/backend`, tous deux en `version 2`. Puis `Success! Revoked token`, et `Restarting container backend & stripe... ✓`.

Relancer `make vault-secrets` et répondre `pk_test_abc` à la première question : `Error: STRIPE_SECRET_KEY must start with sk_test_`. Le script s'arrête avant le login `admin` : rien n'est écrit, et le backend n'est pas redémarré.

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

**Vérification :** `permission denied` pour les deux. `admin` ne lit rien, et n'écrit que dans ses 2 chemins. Le test 6 a déjà montré qu'il peut y écrire. Révoquer ensuite le token, comme au test 5.

### 9. Plus aucun secret visible

```bash
docker compose --profile stripe config | grep -E 'PASSWORD|SECRET|DATABASE_URL'
for c in $(docker compose ps -q); do docker inspect "$c" --format '{{json .Config.Env}}'; done | grep -oE '[A-Z_]*(PASSWORD|SECRET|DATABASE_URL)[A-Z_]*=[^",]*'
```

**Vérification :** seulement deux variables, qui contiennent des **chemins**. La première commande les affiche en YAML, avec le `$$` du compose : `GF_SECURITY_ADMIN_PASSWORD: $$__file{/run/secrets/admin_password}` et `POSTGRES_PASSWORD_FILE: /run/secret/db_password`. La seconde les affiche telles que le conteneur les reçoit : `GF_SECURITY_ADMIN_PASSWORD=$__file{/run/secrets/admin_password}` et `POSTGRES_PASSWORD_FILE=/run/secret/db_password`.

### 10. Les fichiers rendus sont protégés

```bash
docker compose exec vault-agent-grafana ls -ln /tmpfs
```

**Vérification :** `admin_password` en `-r--------`, propriétaire `472`.

### 11. Chaque service s'est connecté

```bash
docker compose ps -a
docker compose exec backup sh -c 'PGPASSWORD="$(cat /run/secrets/db_password)" psql -h db -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select 1"'
docker compose exec backup sh -c 'PGPASSWORD=mauvais psql -h db -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select 1"'
docker compose exec prometheus wget -qO- http://postgres-exporter:9187/metrics | grep '^pg_up'
docker compose logs backup | tail -3
```

**Vérification :**

- tous les `vault-agent-*` sont healthy, `create-monitoring-role` est en `Exited (0)` ;
- le premier `psql` répond `1`, le second `password authentication failed` : la base a le mot de passe de Vault. On passe par le réseau (`-h db`), depuis le conteneur `backup`. Dans le conteneur `db` lui-même, le socket et `127.0.0.1` sont en `trust` : Postgres y accepte n'importe quel mot de passe, et le test ne prouverait rien ;
- `pg_up 1` : postgres-exporter se connecte avec le mot de passe de `metrics_reader` ;
- `backup ok` dans les logs de `backup`.

Pour Grafana, se connecter sur `http://localhost:3001` avec le mot de passe lu à la section [Le mot de passe Grafana](#le-mot-de-passe-grafana).

### 12. Les fausses clés sont remplacées

Après `make vault-secrets` :

```bash
docker compose exec backend sh -c 'tr "\0" "\n" < /proc/1/environ | grep -c run_make_vault_secrets'
docker compose logs stripe-cli | tail -1
```

**Vérification :** `0` : plus aucune fausse clé dans l'environnement du backend. Si le profile `stripe` est actif, `stripe-cli` affiche `Ready!`. Ni `make vault-secrets` ni un nouveau `make` n'affichent plus l'avertissement.

Si le webhook a été laissé vide : `1` (la fausse valeur du webhook est restée), et l'avertissement s'affiche à la fin de `make vault-secrets`.

### 13. Les tokens expirent vite

Se connecter comme au test 5, puis :

```bash
docker compose exec -T -e VAULT_TOKEN="$TOKEN" vault-init vault token lookup | grep ttl
```

**Vérification :** `creation_ttl 15m`. Avant ce réglage, c'était `768h` (32 jours). Révoquer ensuite le token, comme au test 5.

### 14. Prisma marche depuis la machine

```bash
make deploy
```

**Vérification :** `Applying migrations... ✓`. Sans la variable `PRISMA` du Makefile, Prisma s'arrêterait : le `.env` n'a plus de `DATABASE_URL`.

### 15. Un service seul démarre toute la chaîne

```bash
make down
docker compose up -d --wait vault-agent-db
docker compose ps -a vault vault-init vault-agent-db
make
```

**Vérification :** `vault`, `vault-init` et `vault-agent-db` sont `healthy`. Compose a démarré `vault-init` parce que l'Agent en dépend. Sans cette dépendance, Vault restait scellé et le `up` échouait au bout d'environ 80 s.

## Ajouter un secret

Pour choisir le chemin, suivre la règle de nommage de [Qui lit quoi](#qui-lit-quoi).

**Un secret externe :**

1. Dans `scripts/vault/vault-init.sh`, lui donner une fausse valeur au premier lancement, qui passe les vérifications du service : dans le `put` de son chemin, ou dans un nouveau `vault kv put`.
2. Dans `scripts/vault/vault-secrets.sh`, ajouter la saisie avec `ask`, et son test `[ -z ]`.
3. Ajouter son écriture : `kv patch` s'il rejoint un chemin qui a déjà des clés, `kv put` s'il a un chemin à lui.
4. Si c'est un nouveau chemin, le donner en écriture dans `admin.hcl` et en lecture aux policies des services concernés.
5. L'ajouter au template de l'Agent de chaque service qui le lit.
6. [Repartir de zéro](#repartir-de-zéro) : policies et fausses valeurs ne sont écrites qu'au premier lancement. Puis lancer `make vault-secrets`.

**Un secret interne :**

1. Dans `scripts/vault/vault-init.sh`, après la boucle des policies, l'ajouter avec `"$(gen)"` : dans un nouveau `vault kv put`, ou dans le `put` de son chemin.
2. Si c'est un nouveau chemin, le donner en lecture aux policies des services concernés.
3. L'ajouter au template de l'Agent de chaque service qui le lit.
4. [Repartir de zéro](#repartir-de-zéro) : la génération n'a lieu qu'au premier lancement.

## Ajouter un service

1. Créer `infra/vault/policies/<service>.hcl`, avec les chemins dont il a besoin, en lecture seule.
2. Déclarer un volume `approle-<service>` en bas de `docker-compose.yml`, et le monter dans `vault-init` sur `/vault/approle/<service>`.
3. Dans le `case` de `vault-init.sh`, donner l'uid de son Agent (voir [Les uid](#les-uid)). Sinon, le script s'arrête sur `Error: no owner for role <service>`.
4. Créer `infra/vault/agents/<service>.hcl`, sur le modèle des autres.
5. Ajouter le service `vault-agent-<service>` (uid, healthcheck `test -s`, badge en `:ro`) et son volume `secrets-<service>` en tmpfs, avec le même uid.
6. Dans le service : monter `secrets-<service>` en `:ro`, attendre l'Agent (`service_healthy`), et lire le fichier. Vérifier d'abord que **le programme lui-même** lit le fichier (voir le piège Grafana dans [Pièges connus](#pièges-connus)).
7. Repartir de zéro : policies, rôles et propriétaires ne sont créés qu'au premier lancement.

Si le volume `approle-<service>` est oublié, le script s'arrête sur `Error: Unable to write role_id`.

## Repartir de zéro

Le mot de passe de la base et celui de Grafana viennent de Vault. Or Postgres et Grafana ne les appliquent qu'à la création de leur volume. Réinitialiser Vault seul génère de nouveaux mots de passe, que la base et Grafana refuseraient.

Il faut donc tout recréer :

```bash
make re
make vault-secrets
```

Pour garder les données de la base :

```bash
make backup
make re
make restore
make vault-secrets
```

`make restore` passe par `psql` dans le conteneur `db`, sur le socket local, sans mot de passe : il marche avec la nouvelle base. Les comptes `backup_reader` et `metrics_reader` sont recréés au démarrage, avec les nouveaux mots de passe.

Vault est alors réinitialisé : nouvelle clé, nouveaux identifiants pour chaque rôle, nouveaux secrets internes, fausses clés externes. Les vraies sont à saisir de nouveau.

## Pièges connus

- **`/vault/file` a deux sens.** Dans `vault`, c'est `vault-data` (les données). Dans `vault-init`, c'est `key-vault` (la clé). Ce sont deux volumes différents, montés sur le même chemin.
- **`local node not active but active cluster node not found`** (code 500) : une écriture est partie avant que Vault soit actif (voir [Premier lancement](#premier-lancement)). D'où l'attente d'un `200` sur `/v1/sys/health` après le descellement. Sur une machine rapide, l'erreur peut ne jamais apparaître : c'est une course de vitesse.
- **`wget: server returned error: HTTP/1.1 429 Too Many Requests`** dans les logs de `vault-init` : ce n'est pas une erreur. Vault utilise ce code pour dire « en standby ».
- **`Error: healthcheck after unseal`** : Vault n'est toujours pas actif 15 s après le descellement. Regarder `docker compose logs vault`.
- **`Error: vault init failed, see docs/vault.md 'Repartir de zero'`** en boucle : Vault est initialisé, mais le fichier témoin manque. Deux causes possibles :
  - une initialisation s'est interrompue : le root token est perdu et Vault n'est pas configuré ;
  - le volume `key-vault` a été supprimé : la clé est partie avec le témoin, et Vault ne pourra plus jamais être descellé.

  Dans les deux cas, il faut [repartir de zéro](#repartir-de-zéro).
- **`Error key lost remove volume and restart vault contener`** en boucle : le témoin existe, mais le fichier de clé est vide ou absent. Sans la clé, Vault ne peut plus jamais être descellé : repartir de zéro.
- **Une valeur qui commence par `@`** est lue par la CLI de Vault comme un chemin de fichier. Les 3 secrets externes ont un préfixe fixe (`sk_`, `whsec_`, `s-s4t2ud-`) : le cas ne se présente pas.
- **`kv put` remplace tout le chemin.** Pour ajouter une clé à un chemin qui en a déjà, il faut `kv patch`. `patch` demande la capability `patch`, et un chemin qui existe déjà.
- **`make vault-secrets` a besoin d'un terminal.** Il échoue dans un script, en CI, ou avec `exec -T`.
- **Modifier un fichier `.hcl` de `policies/` ne change rien** sur un Vault déjà initialisé : les policies ne sont écrites qu'au premier lancement. Même chose pour le `case` des uid et les TTL.
- **Pas de `set -e` dans `vault-init.sh`** : `vault status` et `vault operator init -status` renvoient `2` en fonctionnement normal. Avec `set -e`, le script s'arrêterait en silence, avec le code 2. Chaque commande importante a son propre `|| { ...; exit 1; }`.
- **Guillemets** : `sh` découpe une variable sans guillemets, `zsh` non. Un test qui marche dans le terminal du Mac peut casser dans le conteneur. Toujours écrire `"$VAR"`, et tester avec `sh -c '...'`. `sh -n scripts/vault/vault-init.sh` vérifie la syntaxe sans rien exécuter.
- **`$( ... )` exécute une commande.** `"$(gen)"` marche, car `gen` est une fonction. Une valeur fixe s'écrit entre guillemets, sans `$( )` : sinon elle devient vide. `sh -n` ne voit pas cette erreur.
- **`Permission denied` dans un volume** : l'image tourne en uid 100, et un dossier de montage absent de l'image est créé au nom de root. D'où `user: "0:0"` sur `vault-init`.
- **`generate-root` refusé** (`403 permission denied`) : depuis Vault 2.x, cet endpoint demande un token. L'ancien comportement se réactive avec `enable_unauthenticated_access = ["generate-root"]` dans `config.hcl`. On ne l'a pas fait : voir le rôle `admin` dans [Choix et justifications](#choix-et-justifications).
- **Changement de volumes ou de `command:`** dans le compose : il faut `docker compose up -d <service>`, pas `restart`, qui relance l'ancien conteneur.
- **Grafana distroless ignore `__FILE`.** Dans l'image normale, `GF_..._FILE` est lu par un script shell de démarrage. L'image distroless n'a pas de shell : la variable est ignorée en silence, et le mot de passe reste `admin`. On utilise donc l'expansion de Grafana lui-même, `$__file{...}`. Dans le compose, chaque `$` s'écrit `$$`.
- **`POSTGRES_PASSWORD` et `POSTGRES_PASSWORD_FILE` à la fois** : `error: both ... are exclusive`, et la base ne démarre pas. Avec `env_file: .env`, l'ancien `POSTGRES_PASSWORD` arrivait encore : c'est une raison de plus pour l'avoir retiré.
- **Agent en root : `setcap: not found`, code `127`.** En root, le script d'entrée de l'image Vault lance `setcap`, absent de l'image, puis passerait à l'utilisateur `vault`. Un Agent tourne donc en non-root, ou avec `entrypoint: [ "vault" ]`, qui saute ce script (cas de `backup`, en `0` sous rootless).
- **`remove_secret_id_file_after_reading` vaut `true` par défaut.** L'Agent supprimerait le badge après la première connexion, et ne pourrait plus se reconnecter. Il est à `false` partout.
- **Un tmpfs sans `mode` est en `1777`.** Tout utilisateur du conteneur lit tout. Et les options de `o` ne tolèrent pas d'espace : `uid=100,mode=0700`, tout collé.
- **Le `tmpfs:` d'un service ne se partage pas** entre conteneurs. Il faut un volume nommé avec `driver_opts`.
- **Plusieurs blocs `template` vers le même fichier** s'écrasent entre eux. Un fichier, un bloc : plusieurs `with secret` dans un seul `contents`.
- **Un Agent ne relit le KV que toutes les 5 minutes** (`static_secret_render_interval`). Le backend relancé juste après `make vault-secrets` relirait les anciennes valeurs. D'où l'arrêt des Agents avant le `up --wait`.
- **`env_template` ne marche pas ici.** Il va avec le bloc `exec`, où l'Agent lance lui-même le programme, dans le même conteneur. Notre Agent est dans un autre conteneur.
- **Un `entrypoint` dans le compose efface le `CMD` du Dockerfile.** Le `command` du backend répète donc `npm run db:migrate && npm run start:prod`. Le chemin de l'`entrypoint` est celui **du conteneur** : le script doit y être monté.
- **`docker compose exec backend` n'a pas les secrets.** `exec` lance un nouveau processus, sans passer par l'entrypoint. Pour déboguer : `docker compose exec backend sh -c '. /run/secret/backend.env && ...'`. `docker compose run` passe, lui, par l'entrypoint.
- **Le volume est un dossier.** Le même volume est monté à des endroits différents : `/tmpfs` dans l'Agent, `/run/secrets` ou `/run/secret` dans le service. Le fichier garde son nom : `/tmpfs/admin_password` dans l'Agent devient `/run/secrets/admin_password` dans Grafana.
- **Un bind mount dont la source n'existe pas** crée un **dossier** vide à ce nom sur la machine. Vérifier le nom du script avant de lancer.

## Limites et suite

À faire dans les tickets suivants :

- **Pas de TLS** (`tls_disable = true`) : les échanges avec Vault passent en clair sur le réseau Docker. Il faudra un certificat valable pour le nom `vault`, que chaque client devra reconnaître.
- **Un réseau Docker dédié à Vault**, avec seulement `vault`, `vault-init` et les Agents. Aujourd'hui, Vault est sur le réseau `default` du compose : tous les conteneurs peuvent le joindre.

Limites connues :

- **Une configuration interrompue ne se reprend pas.** Le root token n'est jamais écrit sur le disque. Si une étape échoue au premier lancement, il est perdu : Vault reste initialisé mais pas configuré, et la seule sortie est de [repartir de zéro](#repartir-de-zéro). C'est le prix pour ne jamais laisser le root token sur le disque.
- Quelqu'un qui a accès à Docker sur la machine peut lire tous les volumes, donc la clé de descellement, tous les badges et tous les fichiers rendus.
- **Personne ne peut administrer Vault après l'init.** Le root token est révoqué, et `admin` n'écrit que des secrets. Personne ne peut donc révoquer un token, changer une policy ou activer l'audit. Un token volé expire au bout d'une heure au plus, mais un badge volé reste valable : la seule parade est de repartir de zéro.
- **Les mots de passe internes ne se changent pas** sans repartir de zéro, y compris celui de Grafana : `admin` n'a pas le droit d'écrire ces chemins. Et changer le mot de passe Grafana dans son interface le désynchronise de Vault.
- **Repartir de zéro efface la base et Grafana** : voir [Repartir de zéro](#repartir-de-zéro) pour garder les données.
- La clé de descellement passe en argument de `vault operator unseal`. Pendant cette commande, elle est visible dans la liste des processus de la machine.
- `make vault-secrets` redemande la clé Stripe et le secret 42 à chaque fois : seul le webhook peut être laissé vide.
- Le rôle `admin` ne lit rien, mais peut remplacer les secrets de `secret/stripe` et `secret/backend`, `JWT_SECRET` compris.
- Pendant un `vault kv put`, la valeur passe en argument de la commande. Pareil pour le mot de passe des comptes `backup_reader` et `metrics_reader`, passé à `psql -v`. Quelqu'un qui a accès à la machine pourrait le voir un instant dans la liste des processus. Il a de toute façon déjà accès à Docker, donc à tout.
- **Les secrets du backend et de `stripe-cli` sont dans l'environnement de leur processus.** Ils ne sont pas dans `docker inspect`, mais quelqu'un qui entre dans le conteneur les lit dans `/proc/1/environ`.
- **`stripe listen` affiche le `whsec_...` dans ses logs.** Quiconque lit `docker compose logs` le voit. Il faut l'accès à Docker, qui donne déjà tout : on l'accepte. Le masquer avec `sed` empêcherait `stripe` de recevoir proprement le signal d'arrêt.
- Les `secret_id` n'expirent pas et n'ont pas de limite d'usage.
- **7 conteneurs de plus**, un Agent par service. L'Agent de `create-monitoring-role` reste allumé, alors que son service s'arrête après avoir créé le compte.
- **`make vault-secrets` coupe le backend** quelques secondes, le temps de le relancer avec les nouvelles clés.
- Pendant les 10 s qui suivent un redémarrage de `vault`, il reste scellé : aucun Agent ne peut lire de secret.
- `vault-data` n'est pas sauvegardé : `make backup` ne sauvegarde que la base. Si le volume est perdu, Vault doit être réinitialisé.
- Aucun journal d'audit n'est activé : Vault ne garde pas de trace de qui a lu quoi.
