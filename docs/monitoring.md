# Monitoring : Prometheus et Grafana

Ce document explique comment l'application est surveillée, quelles alertes existent et comment vérifier que tout fonctionne.

Toutes les commandes se lancent à la racine du projet.

## Vue d'ensemble

```mermaid
flowchart LR
    backend[backend<br/>/api/metrics] -->|scrape 15 s| prometheus[prometheus<br/>stocke + évalue les alertes]
    exporter[postgres-exporter<br/>:9187] -->|scrape 15 s| prometheus
    exporter -->|lit l'état| db[(db)]
    node[node-exporter<br/>:9100] -->|scrape 15 s| prometheus
    node -->|lit en lecture seule| host[(machine<br/>/proc, /sys, disques)]
    prometheus --> grafana[grafana<br/>dashboards]
```

- **backend** expose ses métriques sur `/api/metrics` : mémoire, CPU, event loop, durée des requêtes HTTP, connexions WebSocket.
- **postgres-exporter** se connecte à la base et expose ses métriques (`pg_up`, etc.). Il utilise un compte dédié `metrics_reader`, qui n'a que le rôle `pg_monitor` (lecture des statistiques, pas des données). Ce compte est créé au démarrage par le service `create-monitoring-role`, avec le mot de passe `METRICS_DB_PASSWORD` du `.env`.
- **node-exporter** lit l'état de la machine (CPU, RAM, disques, réseau) et l'expose sur le port 9100. Il n'a que des accès en lecture seule (voir [node-exporter : la machine](#node-exporter--la-machine)).
- **prometheus** va lire ces trois sources toutes les 15 s (pull), garde l'historique dans le volume `prometheus-data` et évalue les alertes.
- **grafana** interroge Prometheus et affiche les dashboards.

Prometheus parle au backend directement sur le réseau Docker, sans passer par nginx. C'est pour ça que nginx peut bloquer `/api/metrics` depuis l'extérieur (403) sans casser le monitoring.

| Service | Adresse | Accès |
|---|---|---|
| Grafana | https://localhost:8443/grafana/ | `GRAFANA_ADMIN_USER` du `.env` / mot de passe généré dans Vault |
| Prometheus | Aucune (pas de port publié) | Réseau Docker uniquement |

Grafana passe par nginx : HTTPS, certificat auto-signé et WAF (exceptions 1009 à 1012 dans [`waf.md`](waf.md)). Prometheus n'est pas publié : seuls Grafana et les autres conteneurs l'atteignent. Si `GRAFANA_ADMIN_USER` manque dans le `.env`, Docker Compose refuse de démarrer et le dit. Le mot de passe est généré par Vault au premier lancement. Pour le lire :

```bash
docker compose exec vault-agent-grafana cat /tmpfs/admin_password
```

Grafana a aussi une page `/metrics` avec ses propres statistiques internes, et elle est publique par défaut, sans mot de passe. Elle est désactivée avec `GF_METRICS_ENABLED=false` dans le compose. Cela ne casse rien, car Prometheus ne lit pas Grafana (voir `infra/prometheus/prometheus.yml`). Depuis, `https://localhost:8443/grafana/metrics` renvoie vers la page de connexion et n'affiche plus aucune statistique.

## Les fichiers

| Fichier | Rôle |
|---|---|
| `infra/prometheus/prometheus.yml` | Quoi scraper, et où sont les règles d'alerte (`rule_files`) |
| `infra/prometheus/alerts.yml` | Les règles d'alerte |
| `infra/grafana/provisioning/datasources/datasource.yml` | Branche Grafana sur Prometheus au démarrage |
| `infra/grafana/provisioning/dashboards/` | Les dashboards « Backend overview » et « Machine overview », chargés automatiquement |
| `docker-compose.yml` (service `node-exporter`) | Les montages en lecture seule et les filtres des disques |
| `backend/src/metrics/` | Définition des métriques côté backend |
| `scripts/db/create-monitoring-role.sh` | Crée (ou met à jour) le compte `metrics_reader` utilisé par postgres-exporter |

Rien n'est à configurer à la main dans Grafana : la source de données et les dashboards sont créés au démarrage.

## Le dashboard « Backend overview »

Il affiche les 15 dernières minutes et se rafraîchit toutes les 10 s.

| Panneau | Ce qu'il montre |
|---|---|
| Mémoire (RSS) | Mémoire utilisée par le processus Node |
| CPU | Taux d'utilisation CPU du backend |
| Event loop lag | Retard de la boucle d'événements Node. S'il monte, le backend est bloqué par du code synchrone |
| Taux de requêtes HTTP | Requêtes par seconde, par route et par code |
| Taux d'erreur HTTP | Part des réponses 5xx (rouge) et 4xx (orange) dans le temps. La ligne rouge horizontale à 5 % est le seuil de l'alerte `HighErrorRate` |
| Connexions WebSocket actives | Nombre de clients connectés en temps réel |
| Latence HTTP p95 | 95 % des requêtes répondent en moins de ce temps |

Les panneaux HTTP **excluent `/api/health` et `/api/metrics`**. Ces deux routes sont appelées en continu par les healthchecks et par Prometheus, elles noieraient le vrai trafic.

## node-exporter : la machine

Le backend et la base peuvent aller bien alors que la machine, elle, ne va pas bien. Un disque plein, par exemple, bloquerait la base et les backups sans prévenir. node-exporter surveille donc la machine elle-même.

### Accès en lecture seule

| Réglage | Effet |
|---|---|
| `/:/host:ro` | La racine de la machine est visible dans `/host`, en lecture seule |
| `--path.rootfs=/host` | node-exporter sait que la machine est dans `/host`. Il retire ce préfixe, donc les chemins affichés sont les vrais (`/`, `/goinfre`...) |
| `read_only: true` | Le système de fichiers du conteneur lui-même est aussi en lecture seule |

Aucun port n'est publié : seul Prometheus le lit, par le réseau Docker (`node-exporter:9100`).

### Fonctionne en root et en rootless

L'exemple de la documentation officielle utilise `network_mode: host`, `pid: host` et `/:/host:ro,rslave`. On ne les utilise pas :

- **`network_mode: host`** : le port 9100 serait ouvert sur toutes les interfaces de la machine, donc lisible depuis le réseau de l'école. En rootless, ce « host » n'est de toute façon pas le vrai réseau du PC, mais celui de rootlesskit. Et Prometheus ne pourrait plus le joindre par son nom de service.
- **`rslave`** : la propagation des montages échoue souvent en rootless.

Ce qu'on perd : les métriques **réseau** sont celles du conteneur node-exporter, pas de la machine (voir [Limites](#limites)). Le reste n'est pas touché :

| Métrique | Source | Valeur de la machine ? |
|---|---|---|
| CPU | `/proc/stat` | Oui : ce fichier n'est pas isolé par conteneur |
| RAM | `/proc/meminfo` | Oui : idem |
| Disques | montage `/host` | Oui |
| Réseau | `/proc/net/dev` | Non : il dépend du réseau du conteneur |

### Ne garder que les vrais disques

Sans filtre, node-exporter liste tout ce qui est monté, et beaucoup de ces montages ne sont pas des disques. Deux flags les excluent avant même que Prometheus les reçoive, ce qui garde l'alerte et le dashboard simples (pas de filtre à répéter dans chaque requête) :

| Flag | Ce qu'on ajoute aux valeurs par défaut | Pourquoi |
|---|---|---|
| `--collector.filesystem.fs-types-exclude` | `tmpfs`, `ramfs` | C'est de la RAM, pas du disque |
| `--collector.filesystem.mount-points-exclude` | `etc`, `run` | Sans `pid: host`, node-exporter voit aussi les montages de son propre conteneur (`/etc/hosts`, `/etc/resolv.conf`, et en rootless `/etc/.ro…`, `/run/.ro…`). Ils pointent vers les mêmes disques que `/` ou `/goinfre`, ce qui donnerait des alertes en double |

> [!IMPORTANT]
> Passer un de ces flags **remplace** sa valeur par défaut, il ne s'y ajoute pas. On a donc recopié la valeur par défaut, puis ajouté nos exclusions. Pour voir les valeurs par défaut :
>
> ```bash
> docker run --rm prom/node-exporter:v1.13.1 --help 2>&1 | grep -A1 exclude
> ```

Les images des snaps (`/snap/...`) sont déjà exclues par défaut (type `squashfs`). C'est mieux ainsi : elles sont toujours pleines à 100 % et déclencheraient l'alerte en permanence.

Résultat sur un PC de l'école (rootless) : `/`, `/boot`, `/boot/efi`, `/goinfre` et `/home/<login>`, c'est-à-dire exactement ce qu'affiche `lsblk`.

## Le dashboard « Machine overview »

Il affiche les 15 dernières minutes et se rafraîchit toutes les 10 s.

| Panneau | Requête | Ce qu'il montre |
|---|---|---|
| Disk | `100 - ((node_filesystem_avail_bytes * 100) / node_filesystem_size_bytes)` | % utilisé, une barre par disque. Rouge à partir de 80 % |
| CPU | `100 - (avg(rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)` | % de CPU utilisé, tous cœurs confondus. Zone rouge au-dessus de 80 % |
| RAM | `100 - ((node_memory_MemAvailable_bytes * 100) / node_memory_MemTotal_bytes)` | % de RAM utilisée. Zone rouge au-dessus de 80 % |
| Réseau | `rate(node_network_receive_bytes_total{device!="lo"}[5m])` et `..._transmit_...` | Octets/s reçus (`in`) et envoyés (`out`) par **le conteneur** node-exporter |

Explications :
- **CPU** : `node_cpu_seconds_total` compte le temps passé par chaque cœur dans chaque mode. On prend le temps `idle` (le CPU ne fait rien), `avg` fait la moyenne des cœurs, et `100 -` donne le temps de travail.
- **RAM** : `MemAvailable` et pas `MemFree`. Linux utilise la RAM libre comme cache disque, qu'il rend dès qu'un programme en a besoin. `MemFree` ne compte pas ce cache et ferait croire que la RAM est presque pleine.
- **Réseau** : `lo` est exclu, c'est le conteneur qui se parle à lui-même.

**Pourquoi 80 % sur le dashboard et 90 % pour l'alerte** : le dashboard prévient plus tôt. Une barre rouge à 80 % laisse le temps de faire de la place avant que l'alerte parte. C'est une deuxième sécurité.

## Les alertes

| Alerte | Se déclenche quand | Sévérité |
|---|---|---|
| `BackendDown` | Prometheus n'arrive plus à lire `/api/metrics` (`up{job="backend"} == 0`) | critical |
| `DatabaseDown` | postgres-exporter n'arrive plus à joindre la base (`pg_up == 0`) | critical |
| `PostgresExporterDown` | Prometheus n'arrive plus à lire postgres-exporter (`up{job="postgres"} == 0`) | critical |
| `NodeExporterDown` | Prometheus n'arrive plus à lire node-exporter (`up{job="node-exporter"} == 0`) | critical |
| `HighErrorRate` | Plus de 5 % des réponses sont des 5xx | warning |
| `HighRequestLatency` | La latence p95 dépasse 0,5 s | warning |
| `DiskUsage` | Un disque est utilisé à plus de 90 %. L'alerte part **par disque**, et le message dit lequel (`{{ $labels.mountpoint }}`) | warning |

Toutes ont `for: 5m` : la condition doit rester vraie 5 minutes avant que l'alerte se déclenche. Ça évite d'alerter sur un redémarrage ou un pic de quelques secondes.

Pourquoi deux alertes pour la base : `pg_up` est produite **par postgres-exporter**. Si c'est l'exporter qui tombe, `pg_up` disparaît au lieu de passer à 0, et `DatabaseDown` ne voit plus rien. `up{job="postgres"}` est produite **par Prometheus** lui-même : elle passe à 0 dans ce cas. Les deux alertes se complètent :

| Panne | `DatabaseDown` | `PostgresExporterDown` |
|---|---|---|
| La base est arrêtée, l'exporter tourne | se déclenche | rien (l'exporter répond) |
| L'exporter est arrêté | rien (`pg_up` absente) | se déclenche |

C'est la même raison pour laquelle `BackendDown` et `NodeExporterDown` utilisent `up` : un service arrêté ne peut plus dire qu'il est arrêté. Sans `NodeExporterDown`, un node-exporter tombé ferait disparaître les métriques disque, et `DiskUsage` ne verrait plus rien.

Pourquoi ces seuils :
- **5 % d'erreurs 5xx** : une 5xx est une erreur du serveur, pas de l'utilisateur. Au-delà de 5 % pendant 5 minutes, ce n'est plus un incident isolé. Les 4xx (mauvais mot de passe, route inconnue...) ne comptent pas : elles sont normales.
- **0,5 s en p95** : l'application est interactive (réservations, tables en temps réel). Au-delà d'une demi-seconde, l'attente devient visible pour l'utilisateur. Le p95 plutôt que la moyenne permet de voir les requêtes lentes, qu'une moyenne cache.
- **90 % de disque** : il reste assez de place pour réagir (supprimer de vieux backups, des images Docker) avant que la base ne puisse plus écrire. L'alerte est par disque, pas sur la somme : avec un disque plein et un disque vide, une somme donnerait 50 % et rien ne partirait.

Une alerte passe par trois états, visibles dans Grafana, sur https://localhost:8443/grafana/alerting/list :

| État | Signification |
|---|---|
| inactive | Condition fausse, tout va bien |
| pending | Condition vraie depuis moins de 5 min |
| firing | Condition vraie depuis plus de 5 min : alerte déclenchée |

## Vérifier que tout fonctionne

### 1. La configuration est valide

```bash
docker compose exec prometheus promtool check config /etc/prometheus/prometheus.yml
```

**Vérification :** `SUCCESS` pour `prometheus.yml` et pour `alerts.yml`. Sur https://localhost:8443/grafana/alerting/list, les 7 alertes apparaissent en `Normal`. Les 3 jobs (`backend`, `postgres`, `node-exporter`) sont `up` : `docker compose exec prometheus wget -qO- http://localhost:9090/api/v1/targets | grep -o '"health":"[a-z]*"'` doit afficher 3 lignes `up`.

> [!NOTE]
> `inactive` ne prouve pas qu'une alerte marche : une expression qui ne trouve aucune donnée (mauvais nom de label par exemple) est aussi `inactive`. Les tests suivants le vérifient.

### 2. Les métriques HTTP sont bien remplies

Générer du trafic sur des routes **non exclues** (adapter le port si `HTTPS_PORT` est différent dans le `.env`, 8443 par défaut) :

```bash
for i in $(seq 100); do curl -sk https://localhost:8443/api/users/me > /dev/null; curl -sk https://localhost:8443/api/nonnono > /dev/null; sleep 1; done
```

Pendant que la boucle tourne (environ 100 s), se connecter à l'application dans le navigateur et naviguer (casinos, tables...) pour produire des réponses 200.

**Vérification :** dans la minute qui suit, sur Grafana, « Taux de requêtes HTTP » monte (une courbe pour la 401 de `/api/users/me`, une pour la 404) et la courbe orange (4xx) de « Taux d'erreur HTTP » monte, entre 0 et 100 %.

> [!NOTE]
> « Taux d'erreur HTTP » montre une **part** du trafic. Si la boucle tourne seule, sans navigation, presque toutes les requêtes sont des erreurs : la courbe 4xx reste collée à 100 % pendant le test, puis s'arrête (sans trafic, 0 ÷ 0 ne donne aucune valeur). Ce n'est pas un bug d'affichage. Sans connexion, `curl` ne peut pas produire de 200 : même `/api/casinos` répond 401.

Pour lire les métriques brutes, il faut passer par l'intérieur du conteneur (nginx bloque `/api/metrics`) :

```bash
docker compose exec backend wget -qO- http://127.0.0.1:3000/api/metrics | grep http_request_duration_seconds_count
```

**Vérification :** le label `route` contient le préfixe, par exemple `route="/api/health"`. Les routes inconnues sont toutes regroupées sous `route="*path"`.

### 3. `BackendDown` se déclenche

```bash
docker compose stop backend
```

**Vérification :** sur https://localhost:8443/grafana/alerting/list, `BackendDown` passe en `Pending` en 30 s au plus, puis en `Firing` après 5 minutes. Les 30 s viennent de deux délais qui s'additionnent : Prometheus lit les métriques toutes les 15 s (`scrape_interval`), et il évalue les alertes toutes les 15 s (`evaluation_interval`).

Remettre en route :

```bash
docker compose start backend
```

### 4. `DatabaseDown` se déclenche

```bash
docker compose stop db
```

**Vérification :** `DatabaseDown` passe en `pending`, puis en `firing` après 5 minutes. `BackendDown` ne se déclenche pas forcément : le backend tourne toujours, seule la base manque.

Remettre en route :

```bash
docker compose start db
```

### 5. `PostgresExporterDown` se déclenche

```bash
docker compose stop postgres-exporter
```

**Vérification :** `PostgresExporterDown` passe en `pending`, puis en `firing` après 5 minutes. `DatabaseDown` reste `inactive` : sans exporter, `pg_up` n'existe plus, c'est justement le cas que cette alerte couvre.

Remettre en route :

```bash
docker compose start postgres-exporter
```

### 6. node-exporter voit bien la machine

Comparer une valeur de Prometheus avec la même valeur lue directement sur la machine. Dans Grafana, sur https://localhost:8443/grafana/explore (source Prometheus) :

| Requête Prometheus | Commande sur la machine | Ce qui doit correspondre |
|---|---|---|
| `node_memory_MemTotal_bytes` | `free -b` | Colonne `total` de la ligne `Mem:`, au chiffre près |
| `node_filesystem_size_bytes{mountpoint="/"}` | `df -B1 /` | Colonne `1B-blocks` |
| `node_filesystem_size_bytes` | `lsblk` | Les mêmes disques, sans `tmpfs`, sans `/etc/...`, sans `/run/...` |

**Vérification :** les valeurs sont identiques. Si la RAM ne correspond pas, node-exporter lit celle du conteneur et pas celle de la machine.

### 7. `NodeExporterDown` se déclenche

```bash
docker compose stop node-exporter
```

**Vérification :** `NodeExporterDown` passe en `pending`, puis en `firing` après 5 minutes. Le dashboard « Machine overview » affiche « No data ».

Remettre en route :

```bash
docker compose start node-exporter
```

`DiskUsage` n'a pas été testée en remplissant vraiment un disque (voir [Limites](#limites)). Pour vérifier qu'elle trouve bien ses données, lancer son expression sans le `> 90` dans Grafana, sur https://localhost:8443/grafana/explore : on doit avoir un pourcentage par disque, proche de la colonne `Use%` de `df -h`.

## Modifier le dashboard

Les dashboards sont **provisionnés** : la référence, ce sont les fichiers de `infra/grafana/provisioning/dashboards/` (`backend-overview.json`, `machine-overview.json`), pas Grafana. Grafana refuse donc d'enregistrer une modification faite dans l'interface (« Cannot save provisioned dashboard »), et le bouton Export demande d'enregistrer d'abord.

Méthode :

1. Concevoir le panneau dans l'interface (Edit → Add → Visualization) pour régler la requête et l'affichage.
2. Récupérer sa configuration : menu `⋮` du panneau → Inspect → **Panel JSON** (« Panel spec » pour la requête et le style, « Panel layout » pour la position).
3. Recopier dans le fichier, au **format classique** (tableau `panels`, avec `type`, `gridPos`, `targets`, `fieldConfig`), uniquement ce qui diffère des valeurs par défaut.
4. Dans Grafana, quitter l'édition sans enregistrer (Discard). Grafana relit le fichier toutes les 10 s.
5. Vérifier que le JSON est valide :

   ```bash
   python3 -m json.tool infra/grafana/provisioning/dashboards/backend-overview.json > /dev/null && echo OK
   ```

> [!WARNING]
> Grafana 13 exporte au format **v2** (`"apiVersion": "dashboard.grafana.app/v2"`, ou des clés `elements` / `layout` / `vizConfig`). Ce format n'est pas celui qu'attend le provisioning par fichier : collé tel quel, il produit des erreurs `field not declared in schema` dans les logs de Grafana. Il contient aussi des valeurs propres à une machine (`resourceVersion`, identifiant du datasource...). Il faut le traduire, pas le copier.

Ne pas mettre de bloc `datasource` dans les panneaux : sans lui, Grafana utilise la source par défaut (`isDefault: true` dans `datasource.yml`), ce qui marche sur toutes les machines.

## Modifier les alertes

1. Éditer `infra/prometheus/alerts.yml`.
2. Relancer Prometheus pour qu'il relise le fichier :

   ```bash
   docker compose restart prometheus
   ```

3. Refaire la vérification 1.

Si Prometheus redémarre en boucle, la config est invalide. Le log dit quel fichier, quelle ligne et quelle règle :

```bash
docker compose logs --tail 20 prometheus
```

Si on ajoute un **nouveau** fichier de règles, il faut aussi le monter dans `docker-compose.yml` (service `prometheus`, `volumes`) et l'ajouter dans `rule_files`. Après un changement dans `docker-compose.yml`, `restart` ne suffit pas, il faut recréer le conteneur :

```bash
docker compose up -d prometheus
```

## Changer le mot de passe Grafana

> [!WARNING]
> Le mot de passe vient de Vault (`secret/grafana`), pas du `.env`. Grafana ne le lit qu'une fois, quand il crée sa base interne dans le volume `grafana-data`. Personne ne peut le changer dans Vault sans repartir de zéro (voir « Limites et suite » dans `docs/vault.md`).

**Méthode 1 : réinitialiser le mot de passe** (garde les préférences)

Attention : le nouveau mot de passe n'existe que dans Grafana. Vault garde l'ancien, et la commande `docker compose exec vault-agent-grafana cat /tmpfs/admin_password` ne donnera plus le bon. Si `grafana-data` est recréé un jour, c'est le mot de passe de Vault qui reviendra.

```bash
docker compose exec -T grafana grafana cli admin reset-admin-password --password-from-stdin
```

Taper le nouveau mot de passe, puis `Ctrl+D`. Avec `--password-from-stdin`, il n'apparaît ni dans l'historique du shell ni dans la liste des processus.

**Méthode 2 : recréer Grafana de zéro** (nécessaire pour changer aussi `GRAFANA_ADMIN_USER`)

```bash
docker compose rm -sf grafana
docker volume rm transcendence_grafana-data
docker compose up -d grafana
```

On ne perd rien d'important : la source de données et le dashboard sont recréés à partir de `infra/grafana/provisioning/`. Seuls les préférences et les comptes ajoutés à la main disparaissent. Grafana reprend alors le mot de passe de Vault.

Le mot de passe de `metrics_reader` (`METRICS_DB_PASSWORD`, dans Vault) n'a pas ce problème : `create-monitoring-role` le réapplique à chaque démarrage.

**Pourquoi ce n'est pas automatique :** la CLI de Grafana sait réinitialiser un mot de passe, mais pas créer le compte s'il n'existe pas. Sur une installation neuve, un reset lancé avant le premier démarrage de Grafana échouerait et bloquerait son lancement.

## Pièges connus

- **Guillemets dans `alerts.yml`** : la valeur de `expr:` n'est pas entre guillemets YAML, donc les `"` de PromQL s'écrivent tels quels, sans `\`. Dans le JSON du dashboard au contraire, ils doivent être échappés (`\"`), car toute la requête est dans une chaîne JSON.
- **Regex PromQL** : elles doivent correspondre à toute la valeur du label. `api/(health|metrics)` ne correspond pas à `/api/health`, il faut le `/` du début.
- **Tester avec `/api/health`** ne fait rien bouger dans Grafana : cette route est exclue des panneaux HTTP.
- **Pas de trafic** : sans requête sur la dernière minute, `HighErrorRate` n'a rien à calculer (division par zéro). L'alerte reste `inactive`, ce qui est le comportement voulu.
- **« No data » au lieu de 0** : une série n'existe qu'après sa première valeur. Tant que le backend n'a jamais renvoyé de 5xx, la requête 5xx ne trouve rien. C'est pour ça que le panneau « Taux d'erreur HTTP » ajoute `or vector(0)` au numérateur. L'alerte n'en a pas besoin : pas de résultat = pas d'alerte.
- **`rate()` seulement sur les compteurs** : `rate` sert aux métriques qui ne font que monter (`_total`, `_count`, `_bucket`). Sur une gauge comme `websockets_connections_active`, il prendrait chaque baisse pour un redémarrage et afficherait n'importe quoi.
- **Connexions WebSocket refusées en local** : le backend compare l'`Origin` du navigateur à `FRONTEND_URL`. Si le `.env` contient `http://` au lieu de `https://`, toutes les connexions sont refusées (`WS refused (bad origin)` dans les logs) et le panneau reste à 0.
- **Prometheus ne voit pas un changement** : après avoir ajouté un volume dans `docker-compose.yml`, `restart` relance l'ancien conteneur. Vérifier sur https://localhost:8443/grafana/alerting/list que le nombre de règles est le bon, sinon `docker compose up -d prometheus`.
- **node-exporter ignore les nouveaux flags** : même cause. Après un changement de `command:`, il faut `docker compose up -d node-exporter`. Pour voir les arguments avec lesquels il tourne vraiment : `docker inspect -f '{{json .Args}}' transcendence-node-exporter-1`.
- **`$` dans `docker-compose.yml`** : compose prend `$` pour le début d'une variable. Dans les regex des flags node-exporter, il s'écrit `$$`.
- **Pas de guillemets dans les regex de `command:`** : dans `--help`, les `"` servent au shell. Dans la liste YAML, ils feraient partie de la regex, qui ne correspondrait plus à rien (même les exclusions par défaut seraient perdues).
- **`avg()` supprime les labels** : dans le panneau CPU, `{{instance}}` dans la légende ne donnerait rien. On y met donc un texte fixe.
- **`process_*` n'est pas la machine** : `process_cpu_seconds_total` et `process_resident_memory_bytes` existent aussi pour `job="node-exporter"`, mais ils mesurent le programme node-exporter lui-même. Pour la machine, ce sont les métriques `node_*`.

## Limites

- Personne n'est prévenu quand une alerte se déclenche : il n'y a pas d'Alertmanager. Les alertes ne sont visibles que dans Grafana (https://localhost:8443/grafana/alerting/list).
- `HighErrorRate` et `HighRequestLatency` n'ont été vérifiées que sur leurs données, pas en provoquant une vraie panne (il faudrait un backend qui renvoie des 5xx ou qui répond lentement).
- L'historique des métriques est dans le volume `prometheus-data`, sur la même machine. `make fclean` le supprime, comme tous les volumes.
- Pas de métriques **par conteneur** (CPU ou mémoire de chaque service) : cAdvisor n'est pas installé. node-exporter donne la machine entière, pas le détail par service.
- Le panneau réseau montre le trafic **du conteneur** node-exporter, pas celui de la machine. Il faudrait `network_mode: host`, qu'on a écarté (port ouvert sur le réseau, et inutile en rootless, voir [Fonctionne en root et en rootless](#fonctionne-en-root-et-en-rootless)).
- `DiskUsage` n'a été vérifiée que sur ses données, pas en remplissant vraiment un disque au-delà de 90 %.
- Le compteur de connexions WebSocket est en mémoire dans le backend : il repart à 0 à chaque redémarrage, ce qui est juste puisque les connexions sont coupées aussi.
