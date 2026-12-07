# Monitoring : Prometheus et Grafana

Ce document explique comment l'application est surveillée, quelles alertes existent et comment vérifier que tout fonctionne. Rédigé avec l'aide d'une IA (Claude), à relire et valider par l'équipe.

Toutes les commandes se lancent à la racine du projet.

## Vue d'ensemble

```mermaid
flowchart LR
    backend[backend<br/>/api/metrics] -->|scrape 15 s| prometheus[prometheus<br/>stocke + évalue les alertes]
    exporter[postgres-exporter<br/>:9187] -->|scrape 15 s| prometheus
    exporter -->|lit l'état| db[(db)]
    prometheus --> grafana[grafana<br/>dashboards]
```

- **backend** expose ses métriques sur `/api/metrics` : mémoire, CPU, event loop, durée des requêtes HTTP, connexions WebSocket.
- **postgres-exporter** se connecte à la base et expose ses métriques (`pg_up`, etc.). Il utilise un compte dédié `metrics_reader`, qui n'a que le rôle `pg_monitor` (lecture des statistiques, pas des données). Ce compte est créé au démarrage par le service `create-monitoring-role`, avec le mot de passe `METRICS_DB_PASSWORD` du `.env`.
- **prometheus** va lire ces deux sources toutes les 15 s (pull), garde l'historique dans le volume `prometheus-data` et évalue les alertes.
- **grafana** interroge Prometheus et affiche les dashboards.

Prometheus parle au backend directement sur le réseau Docker, sans passer par nginx. C'est pour ça que nginx peut bloquer `/api/metrics` depuis l'extérieur (403) sans casser le monitoring.

| Service | Adresse | Accès |
|---|---|---|
| Prometheus | http://localhost:9090 | Sans connexion |
| Grafana | http://localhost:3001 | `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` du `.env` |

Les deux ne sont publiés que sur `127.0.0.1` de la machine. Si une des deux variables Grafana manque dans le `.env`, Docker Compose refuse de démarrer et affiche laquelle.

## Les fichiers

| Fichier | Rôle |
|---|---|
| `infra/prometheus/prometheus.yml` | Quoi scraper, et où sont les règles d'alerte (`rule_files`) |
| `infra/prometheus/alerts.yml` | Les règles d'alerte |
| `infra/grafana/provisioning/datasources/datasource.yml` | Branche Grafana sur Prometheus au démarrage |
| `infra/grafana/provisioning/dashboards/` | Le dashboard « Backend overview », chargé automatiquement |
| `backend/src/metrics/` | Définition des métriques côté backend |
| `scripts/create-monitoring-role.sh` | Crée (ou met à jour) le compte `metrics_reader` utilisé par postgres-exporter |

Rien n'est à configurer à la main dans Grafana : la source de données et le dashboard sont créés au démarrage.

## Le dashboard « Backend overview »

Il affiche les 15 dernières minutes et se rafraîchit toutes les 10 s.

| Panneau | Ce qu'il montre |
|---|---|
| Mémoire (RSS) | Mémoire utilisée par le processus Node |
| CPU | Taux d'utilisation CPU du backend |
| Event loop lag | Retard de la boucle d'événements Node. S'il monte, le backend est bloqué par du code synchrone |
| Taux de requêtes HTTP | Requêtes par seconde, par route et par code |
| Taux d'erreur HTTP | Part des réponses 5xx et 4xx |
| Connexions WebSocket actives | Nombre de clients connectés en temps réel |
| Latence HTTP p95 | 95 % des requêtes répondent en moins de ce temps |

Les panneaux HTTP **excluent `/api/health` et `/api/metrics`**. Ces deux routes sont appelées en continu par les healthchecks et par Prometheus, elles noieraient le vrai trafic.

## Les alertes

| Alerte | Se déclenche quand | Sévérité |
|---|---|---|
| `BackendDown` | Prometheus n'arrive plus à lire `/api/metrics` (`up{job="backend"} == 0`) | critical |
| `DatabaseDown` | postgres-exporter n'arrive plus à joindre la base (`pg_up == 0`) | critical |
| `HighErrorRate` | Plus de 5 % des réponses sont des 5xx | warning |
| `HighRequestLatency` | La latence p95 dépasse 0,5 s | warning |

Toutes ont `for: 5m` : la condition doit rester vraie 5 minutes avant que l'alerte se déclenche. Ça évite d'alerter sur un redémarrage ou un pic de quelques secondes.

Pourquoi ces seuils :
- **5 % d'erreurs 5xx** : une 5xx est une erreur du serveur, pas de l'utilisateur. Au-delà de 5 % pendant 5 minutes, ce n'est plus un incident isolé. Les 4xx (mauvais mot de passe, route inconnue...) ne comptent pas : elles sont normales.
- **0,5 s en p95** : l'application est interactive (réservations, tables en temps réel). Au-delà d'une demi-seconde, l'attente devient visible pour l'utilisateur. Le p95 plutôt que la moyenne permet de voir les requêtes lentes, qu'une moyenne cache.

Une alerte passe par trois états, visibles sur http://localhost:9090/alerts :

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

**Vérification :** `SUCCESS` pour `prometheus.yml` et pour `alerts.yml`. Sur http://localhost:9090/alerts, les 4 alertes apparaissent en `inactive`.

> [!NOTE]
> `inactive` ne prouve pas qu'une alerte marche : une expression qui ne trouve aucune donnée (mauvais nom de label par exemple) est aussi `inactive`. Les tests suivants le vérifient.

### 2. Les métriques HTTP sont bien remplies

Générer du trafic sur des routes **non exclues** (adapter le port si `HTTPS_PORT` est différent dans le `.env`, 8443 par défaut) :

```bash
for i in $(seq 100); do curl -sk https://localhost:8443/api/users/me > /dev/null; curl -sk https://localhost:8443/api/nonnono > /dev/null; done
```

**Vérification :** dans la minute qui suit, sur Grafana, « Taux de requêtes HTTP » monte (une courbe pour la 401 de `/api/users/me`, une pour la 404) et la part de 4xx monte dans « Taux d'erreur HTTP ».

Pour lire les métriques brutes, il faut passer par l'intérieur du conteneur (nginx bloque `/api/metrics`) :

```bash
docker compose exec backend wget -qO- http://127.0.0.1:3000/api/metrics | grep http_request_duration_seconds_count
```

**Vérification :** le label `route` contient le préfixe, par exemple `route="/api/health"`. Les routes inconnues sont toutes regroupées sous `route="*path"`.

### 3. `BackendDown` se déclenche

```bash
docker compose stop backend
```

**Vérification :** sur http://localhost:9090/alerts, `BackendDown` passe en `pending` en 30 s au plus, puis en `firing` après 5 minutes. Les 30 s viennent de deux délais qui s'additionnent : Prometheus lit les métriques toutes les 15 s (`scrape_interval`), et il évalue les alertes toutes les 15 s (`evaluation_interval`).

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
> Modifier `GRAFANA_ADMIN_PASSWORD` dans le `.env` ne suffit pas. Grafana ne lit cette variable qu'une fois, quand il crée sa base interne dans le volume `grafana-data`. Ensuite, l'ancien mot de passe reste valide.

**Méthode 1 : réinitialiser le mot de passe** (garde les préférences)

Après avoir changé le `.env` :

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

On ne perd rien d'important : la source de données et le dashboard sont recréés à partir de `infra/grafana/provisioning/`. Seuls les préférences et les comptes ajoutés à la main disparaissent.

Le mot de passe de `metrics_reader` (`METRICS_DB_PASSWORD`) n'a pas ce problème : `create-monitoring-role` le réapplique à chaque démarrage.

**Pourquoi ce n'est pas automatique :** la CLI de Grafana sait réinitialiser un mot de passe, mais pas créer le compte s'il n'existe pas. Sur une installation neuve, un reset lancé avant le premier démarrage de Grafana échouerait et bloquerait son lancement.

## Pièges connus

- **Guillemets dans `alerts.yml`** : la valeur de `expr:` n'est pas entre guillemets YAML, donc les `"` de PromQL s'écrivent tels quels, sans `\`. Dans le JSON du dashboard au contraire, ils doivent être échappés (`\"`), car toute la requête est dans une chaîne JSON.
- **Regex PromQL** : elles doivent correspondre à toute la valeur du label. `api/(health|metrics)` ne correspond pas à `/api/health`, il faut le `/` du début.
- **Tester avec `/api/health`** ne fait rien bouger dans Grafana : cette route est exclue des panneaux HTTP.
- **Pas de trafic** : sans requête sur la dernière minute, `HighErrorRate` n'a rien à calculer (division par zéro). L'alerte reste `inactive`, ce qui est le comportement voulu.

## Limites

- Personne n'est prévenu quand une alerte se déclenche : il n'y a pas d'Alertmanager. Les alertes ne sont visibles que sur http://localhost:9090/alerts.
- `HighErrorRate` et `HighRequestLatency` n'ont été vérifiées que sur leurs données, pas en provoquant une vraie panne (il faudrait un backend qui renvoie des 5xx ou qui répond lentement).
- L'historique des métriques est dans le volume `prometheus-data`, sur la même machine. `make fclean` le supprime, comme tous les volumes.
