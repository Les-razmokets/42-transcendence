# Reprise après sinistre : base de données

Ce document dit quoi faire quand la base PostgreSQL est en panne ou que des données sont perdues. Rédigé avec l'aide d'une IA (Claude), à relire et valider par l'équipe.

Toutes les commandes se lancent à la racine du projet.

## Les sauvegardes

- Le service `backup` fait une sauvegarde à son démarrage, puis toutes les 24 h (`scripts/db/backup.sh`).
- Si la base est vide (aucun utilisateur, ou pas encore de tables), il ne sauvegarde rien et réessaie 5 minutes plus tard.
- `make backup` en fait une à la main.
- Elles sont dans `backups/`, nommées `mydatabase_AAAAMMJJ_HHMMSS.bak` (heure UTC).
- Le service `backup` garde les 30 plus récentes.

```mermaid
flowchart LR
    db[(db)] -->|pg_dump| backup[service backup]
    backup --> dossier[dossier backups/]
    dossier -->|make restore| db
```

## Que faire ?

```mermaid
flowchart TD
    A[Problème détecté] --> B{La base tourne ?}
    B -->|Non| C[Cas 1 : la redémarrer]
    C --> D{Elle redémarre ?}
    D -->|Oui| E{Les données sont là ?}
    D -->|Non| F[Cas 2 : volume perdu ou abîmé]
    B -->|Oui| E
    E -->|Oui| G[Rien à restaurer]
    E -->|Non| H[Cas 3 : restaurer une sauvegarde]
    F --> H
```

La page `https://localhost:8443/status` montre si le backend et la base répondent. Elle ne détecte pas des données effacées ou fausses.

## Cas 1 : le conteneur `db` est arrêté

**Symptôme :** `/status` affiche la base « en panne ».

```bash
docker compose ps -a db
docker compose logs --tail 50 db
docker compose up -d --wait db
```

**Vérification :** `/status` affiche la base « opérationnel ».

## Cas 2 : le volume de la base est perdu ou abîmé

**Symptôme :** la base ne redémarre pas, ou elle redémarre vide.

1. Arrêter les sauvegardes automatiques :

   ```bash
   docker compose stop backup
   ```

2. Seulement si la base **ne redémarre pas**, supprimer son volume. Cette action est définitive :

   ```bash
   docker compose down
   docker volume rm transcendence_db_data
   ```

3. Suivre le cas 3.

## Cas 3 : des données sont perdues ou fausses

> [!WARNING]
> Tout ce qui a été écrit après la sauvegarde choisie sera perdu.

1. Arrêter les sauvegardes automatiques. Sinon, des sauvegardes de la base abîmée peuvent remplacer les bonnes :

   ```bash
   docker compose stop backup
   ```

2. Choisir la dernière sauvegarde faite **avant** le problème :

   ```bash
   ls -l backups/
   ```

3. La restaurer, en indiquant toujours le fichier. La plus récente peut contenir la base abîmée :

   ```bash
   make restore file=backups/mydatabase_AAAAMMJJ_HHMMSS.bak
   ```

4. Relancer tous les services, dont `backup` :

   ```bash
   make up
   ```

**Vérification :** `/status` est « opérationnel » partout, et les données attendues sont visibles dans l'application.

Si la restauration échoue, la base actuelle n'est pas remplacée tant que la sauvegarde n'a pas été chargée en entier dans une base temporaire. Essayer la sauvegarde précédente.

## Limites

- Les sauvegardes sont sur la même machine que la base. Si la machine est perdue, elles le sont aussi. Une copie hors du serveur reste à mettre en place avec le VPS.
- Avec une sauvegarde par jour, on peut perdre jusqu'à 24 h de données.
- Chaque redémarrage du service `backup` crée une sauvegarde, sauf si la base est vide. Plusieurs redémarrages rapprochés réduisent donc la période couverte par les 30 fichiers.
- Un problème découvert trop tard (au-delà d'environ 30 jours) ne peut plus être réparé : toutes les sauvegardes le contiennent.
- L'alerte Prometheus `DatabaseDown` détecte une base arrêtée (voir [`monitoring.md`](monitoring.md)), mais ne prévient personne : il faut aller voir https://localhost:8443/grafana/alerting/list. Des données effacées ou fausses ne sont pas détectées.
