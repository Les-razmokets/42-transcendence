# Architecture de déploiement

## État actuel

État réel du `docker-compose.yml`. Le navigateur ne parle qu'à `nginx`, qui répartit les requêtes vers le frontend et le backend.

```mermaid
flowchart TB
    Client["Navigateur (hôte)"]
    Stripe["Stripe<br/>(service externe)"]

    subgraph Compose["docker compose — réseau par défaut du projet"]
        direction TB

        subgraph Entree["Entrée"]
            Nginx["nginx<br/>HTTPS :443 · HTTP :80 → redirection"]
            Certif["genere-certif<br/>(une fois au démarrage)<br/>certificat auto-signé"]
        end

        subgraph App["Application"]
            Frontend["frontend<br/>Vite dev server · :5173"]
            Backend["backend<br/>NestJS · :3000<br/>REST + Socket.IO"]
            DB[("db<br/>PostgreSQL 18 · :5432")]
            Backup["backup<br/>pg_dump toutes les 24 h"]
        end

        subgraph Monitoring["Monitoring"]
            Prometheus["prometheus · :9090<br/>métriques + alertes"]
            Grafana["grafana · :3001<br/>dashboards"]
            Exporter["postgres-exporter · :9187"]
            Role["create-monitoring-role<br/>(une fois au démarrage)"]
        end

        subgraph Secrets["Secrets"]
            Vault["vault · :8200<br/>coffre à secrets<br/>stockage raft"]
            VaultInit["vault-init<br/>init, descellement,<br/>secrets internes"]
        end

        StripeCLI["stripe-cli<br/>(profil stripe, dev uniquement)"]

        VaultInit -- "configure, redescelle" --> Vault
        Certif -. "cert.crt / cert.key" .-> Nginx
        Nginx -- "/" --> Frontend
        Nginx -- "/api" --> Backend
        Nginx -- "/socket.io/ (Upgrade)" --> Backend
        Backend -- "Prisma" --> DB
        Backup -- "pg_dump → ./backups" --> DB
        Prometheus -. "scrape /api/metrics" .-> Backend
        Prometheus -. "scrape" .-> Exporter
        Exporter -- "metrics_reader" --> DB
        Role -- "crée metrics_reader" --> DB
        Grafana -- "requêtes PromQL" --> Prometheus
        StripeCLI -- "webhooks → /api/payments/webhook" --> Backend
    end

    Client -- "HTTPS :8443" --> Nginx
    Backend -- "API paiement" --> Stripe
    Stripe -. "événements" .-> StripeCLI
```

**Notes qui ne tiennent pas dans le dessin :**
- Ports publiés sur la machine, tous sur `127.0.0.1` uniquement : nginx (`8443` en HTTPS, `8080` en HTTP, modifiables avec `HTTPS_PORT` / `HTTP_PORT` dans le `.env`), `db` (`5432`), `prometheus` (`9090`), `grafana` (`3001`). Le backend et le frontend ne sont **pas** publiés : on passe forcément par nginx.
- nginx résout les noms `frontend` et `backend` à chaque requête (`resolver 127.0.0.11`). Sans ça, il garderait l'ancienne adresse IP d'un conteneur recréé et renverrait des erreurs.
- nginx renvoie 403 sur `/api/metrics` : seules les métriques lues depuis le réseau Docker (par Prometheus) passent. Voir [`monitoring.md`](monitoring.md).
- Ordre de démarrage (`depends_on`) : `db` doit être `healthy` avant `backend`, `backup` et `postgres-exporter`. nginx attend `backend` et `frontend` healthy, et la fin de `genere-certif`. `grafana` attend `prometheus` healthy. `vault-init` attend seulement que `vault` soit démarré, car c'est lui qui le rend healthy en le descellant.
- `vault` n'est pas publié, et aucun service ne le lit encore : ils utilisent toujours le `.env`. Voir [`vault.md`](vault.md).
- `stripe-cli` ne démarre qu'avec le profil `stripe` (`docker compose --profile stripe up`). Il remplace, en développement, les webhooks que Stripe enverrait à un serveur public.

## Ce qui reste à faire

Différences entre l'état actuel et l'architecture visée pour le rendu. À valider par l'équipe.

- **`vault`** (secrets) : dans le compose, avec `vault-init`. Les secrets y sont rangés, mais les services lisent encore le `.env`. Les échanges avec Vault ne sont pas encore chiffrés (pas de TLS). Voir [`vault.md`](vault.md#limites-et-suite).
- **Frontend en production** : il tourne encore avec le serveur de dev Vite. Choix à valider : faire un vrai build statique (`vite build`) servi directement par nginx, ce qui supprime le conteneur `frontend` en production.
- **Webhooks Stripe en production** : sans `stripe-cli`, Stripe devra appeler le backend en passant par nginx, ce qui suppose une adresse publique (VPS).
- **Notifications d'alerte** : Prometheus détecte les pannes, mais personne n'est prévenu (pas d'Alertmanager).
