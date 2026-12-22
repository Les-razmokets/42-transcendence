# Architecture de déploiement

## État actuel

État réel du `docker-compose.yml`. Le navigateur ne parle qu'à `nginx`, qui répartit les requêtes vers le frontend et le backend.

```mermaid
flowchart TB
    Client["Navigateur (hôte)"]
    Stripe["Stripe<br/>(service externe)"]

    subgraph Compose["docker compose — réseau default, sauf vault-networks"]
        direction TB

        subgraph Entree["Entrée"]
            Nginx["nginx + WAF<br/>ModSecurity + OWASP CRS<br/>HTTPS :443 · HTTP :80 → redirection"]
            Certif["genere-certif<br/>(une fois au démarrage)<br/>certificat auto-signé"]
        end

        subgraph App["Application"]
            Frontend["frontend<br/>Vite dev server · :5173"]
            Backend["backend<br/>NestJS · :3000<br/>REST + Socket.IO"]
            DB[("db<br/>PostgreSQL 18 · :5432")]
            Backup["backup<br/>pg_dump toutes les 24 h"]
        end

        subgraph Monitoring["Monitoring"]
            Prometheus["prometheus<br/>métriques + alertes"]
            Grafana["grafana<br/>dashboards"]
            Exporter["postgres-exporter · :9187"]
            Role["create-monitoring-role<br/>(une fois au démarrage)"]
        end

        subgraph Secrets["Secrets — réseau vault-networks, sans internet"]
            Vault["vault · HTTPS :8200<br/>coffre à secrets<br/>stockage raft"]
            VaultInit["vault-init<br/>init, descellement,<br/>secrets internes"]
            Agents["vault-agent-*<br/>un par service<br/>secrets en RAM (tmpfs)"]
        end

        CertifVault["genere-certif-vault<br/>(une seule fois)<br/>certificat auto-signé"]
        StripeCLI["stripe-cli<br/>(profil stripe, dev uniquement)"]

        VaultInit -- "configure, redescelle" --> Vault
        Agents -- "login AppRole + lecture" --> Vault
        CertifVault -. "vault.crt / vault.key" .-> Vault
        CertifVault -. "vault.crt" .-> VaultInit & Agents
        Agents -. "fichier de secrets" .-> DB & Backend & Backup & Exporter & Role & Grafana & StripeCLI
        Certif -. "cert.crt / cert.key" .-> Nginx
        Nginx -- "/" --> Frontend
        Nginx -- "/api" --> Backend
        Nginx -- "/socket.io/ (Upgrade)" --> Backend
        Nginx -- "/grafana/" --> Grafana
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
- Ports publiés sur la machine, tous sur `127.0.0.1` uniquement : nginx (`8443` en HTTPS, `8080` en HTTP, modifiables avec `HTTPS_PORT` / `HTTP_PORT` dans le `.env`), `db` (`5432`). Prometheus, Grafana, le backend et le frontend ne sont **pas** publiés : on passe forcément par nginx (Grafana sur `/grafana/`).
- nginx résout les noms `frontend` et `backend` à chaque requête (`resolver 127.0.0.11`). Sans ça, il garderait l'ancienne adresse IP d'un conteneur recréé et renverrait des erreurs.
- Toute requête qui entre par nginx passe d'abord par le WAF : une attaque reçoit un 403. Voir [`waf.md`](waf.md).
- nginx renvoie 403 sur `/api/metrics` : seules les métriques lues depuis le réseau Docker (par Prometheus) passent. Voir [`monitoring.md`](monitoring.md).
- Deux réseaux Docker : `vault-networks` relie `vault`, `vault-init` et les `vault-agent-*`, qui ne sont que là et n'ont pas accès à internet. Tout le reste est sur `default`. Les flèches en pointillés entre les deux sont des fichiers partagés par un volume, pas des échanges réseau.
- Ordre de démarrage (`depends_on`) :
  - `vault` attend la fin de `genere-certif-vault`, qui crée son certificat au premier lancement.
  - `vault-init` attend seulement que `vault` soit démarré, car c'est lui qui le rend healthy en le descellant.
  - Chaque `vault-agent-*` attend `vault` et `vault-init` healthy.
  - Chaque service qui a des secrets attend son Agent healthy. Ce sont `db`, `backend`, `backup`, `postgres-exporter`, `create-monitoring-role`, `grafana` et `stripe-cli`.
  - `db` doit être healthy avant `backend`, `backup`, `create-monitoring-role` et `postgres-exporter`. `postgres-exporter` attend aussi la fin de `create-monitoring-role`.
  - nginx attend `backend` et `frontend` healthy, et la fin de `genere-certif`. `grafana` attend `prometheus` healthy. `stripe-cli` attend `backend` healthy.
- `vault` n'est pas publié, et n'accepte que HTTPS (TLS 1.3). Chaque service lit ses secrets dans un fichier en RAM, écrit par son propre Vault Agent : il ne parle jamais à Vault. Le `.env` ne contient que de la configuration. Voir [`vault.md`](vault.md).
- `stripe-cli` ne démarre qu'avec le profil `stripe` (`docker compose --profile stripe up`). Il remplace, en développement, les webhooks que Stripe enverrait à un serveur public.

## Ce qui reste à faire

Différences entre l'état actuel et l'architecture visée pour le rendu. À valider par l'équipe.

- **Frontend en production** : il tourne encore avec le serveur de dev Vite. Choix à valider : faire un vrai build statique (`vite build`) servi directement par nginx, ce qui supprime le conteneur `frontend` en production.
- **Webhooks Stripe en production** : sans `stripe-cli`, Stripe devra appeler le backend en passant par nginx, ce qui suppose une adresse publique (VPS).
- **Notifications d'alerte** : Prometheus détecte les pannes, mais personne n'est prévenu (pas d'Alertmanager).
