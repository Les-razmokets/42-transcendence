# WAF : ModSecurity + OWASP CRS

Un WAF (Web Application Firewall) lit les requêtes HTTP avant l'application. Une requête qui ressemble à une attaque reçoit un `403` et n'atteint jamais le backend.

- **ModSecurity** est le moteur.
- **OWASP CRS** (Core Rule Set) est le jeu de règles.

## Utilisation

Rien à installer : le WAF fait partie du service `nginx`.

```bash
make
./scripts/tests/verify-waf.sh
```

Voir les requêtes bloquées :

```bash
docker compose logs --no-log-prefix nginx | grep 949110
```

Après une modification de `infra/nginx/exception.conf`, les règles ne sont relues qu'au redémarrage :

```bash
docker compose up -d --force-recreate nginx
```

## Le choix : dans nginx, pas devant

L'image du service `nginx` est remplacée par `owasp/modsecurity-crs:4.31.0-nginx-alpine-202612181212` (nginx avec ModSecurity et CRS).

L'autre option était un conteneur WAF placé devant nginx. Elle a été écartée :

- ce conteneur devrait déchiffrer le TLS lui-même ;
- nginx ne verrait plus l'IP du client mais celle du WAF, ce qui casse `X-Forwarded-For` et la limite de requêtes par IP.

Conséquences de cette image :

- **Configuration en template.** L'image génère `conf.d/default.conf` au démarrage. Notre fichier est donc monté sur `/etc/nginx/templates/conf.d/default.conf.template`. `envsubst` ne remplace que les variables d'environnement définies, nos variables nginx restent intactes.
- **Utilisateur non root.** nginx tourne avec l'uid `101`. La clé TLS est en mode `600` : `genere-certif` la donne à cet uid (`chown 101`).

## Réglages

Dans `docker-compose.yml`, service `nginx` :

| Variable | Valeur | Rôle |
| --- | --- | --- |
| `MODSEC_RULE_ENGINE` | `On` | Bloque. `DetectionOnly` journalise sans bloquer. |
| `BLOCKING_PARANOIA` | `2` | Quelles règles sont actives. |
| `ANOMALY_INBOUND` | `5` | À partir de quel score la requête est bloquée. |
| `ALLOWED_METHODS` | `GET HEAD POST OPTIONS PUT PATCH DELETE` | Méthodes HTTP acceptées. |
| `MODSEC_AUDIT_LOG_PARTS` | `AJDEHZ` | Contenu de l'audit log. |

**Paranoïa 2.** Le niveau 1 est le minimum de CRS. Le site gère des comptes et des paiements, et le sujet demande un WAF strict. Le niveau 2 ajoute des règles, au prix de quelques faux positifs à corriger.

**Seuil 5.** Chaque règle qui correspond ajoute des points, et une règle critique en vaut 5. Une seule suffit donc à bloquer. À 10, une attaque qui ne déclenche qu'une règle critique passerait.

**Méthode de mise en place.** Le WAF a d'abord tourné en `DetectionOnly` pendant un parcours complet du site (inscription, connexion 42, réservation, paiement, staff, admin), en paranoïa 1 puis 2. Les faux positifs ont été corrigés, puis le blocage activé.

## Exceptions

Elles sont dans `infra/nginx/exception.conf`, monté sur `REQUEST-900-EXCLUSION-RULES-BEFORE-CRS.conf`. CRS lit ses fichiers par ordre alphabétique : les exceptions passent avant les règles d'attaque. Chacune est limitée à un chemin, sauf la 1008.

| Règle | Chemin | Ce qui est retiré | Pourquoi |
| --- | --- | --- | --- |
| 1001, 1002 | `/@fs/app/shared/`, `/@fs/app/node_modules/` | règle 930130 | Le serveur de dev Vite utilise `/@fs/`. |
| 1003 | `Logo.module.css` | règle 930130 | Le nom contient `go.mod`. |
| 1004 à 1006 | `/api/auth/register`, `/api/auth/login`, `/api/users/me` | toutes les règles CRS, sur le champ `password` uniquement | Voir ci-dessous. |
| 1007 | `/node_modules/.vite/deps/` | règle 930121, sur l'en-tête `Referer` | Le `Referer` contient `node_modules/`. |
| 1008 | toutes les routes | règle 950100 | Voir ci-dessous. |
| 1009 | `/grafana/api/ds/query` | toutes les règles CRS, sur `expr` et `legendFormat` des 2 premières requêtes | Les requêtes PromQL des dashboards. Voir ci-dessous. |
| 1010 | `/grafana/`, appelé depuis `/grafana/alerting/` | règle 920271, sur l'en-tête `Referer` | L'URL d'une page d'alerte contient des caractères de contrôle. |
| 1011 | `/grafana/api/v1/eval` | toutes les règles CRS, sur `model.expr` de la première requête | Le graphique d'une page d'alerte. Voir ci-dessous. |
| 1012 | `/grafana/alerting/` | règles 920271 (URL) et 932240 (chemin) | L'URL d'une page d'alerte contient `$` et des caractères de contrôle. |

**Le champ mot de passe.** Un mot de passe est un texte libre : il peut contenir `">` ou `<script>`. Le WAF le prenait pour une attaque, et le « Matched Data » l'écrivait en clair dans les logs. L'exclure est sans risque ici : le mot de passe est seulement haché avec argon2, il n'est jamais mis dans une requête SQL ni affiché. Les autres champs de la requête restent vérifiés.

Une nouvelle route qui reçoit un mot de passe doit être ajoutée à cette liste.

**Grafana derrière le WAF.** Grafana est servi par nginx sur `/grafana/` : le navigateur lui parle en HTTPS et chaque requête passe par ModSecurity. Les dashboards envoient leurs requêtes PromQL dans le corps de `POST /grafana/api/ds/query`, et la page d'une alerte envoie l'expression à `POST /grafana/api/v1/eval`. Le PromQL (`!~`, parenthèses, `{{route}}` dans les légendes) ressemble à de l'injection SQL, de template ou de commande : sans exception, Grafana reçoit des 403. L'exclusion est sans risque : ces requêtes ne sont exécutées que par Prometheus. Elle ne vise que les champs `expr` et `legendFormat`, le reste de la requête reste vérifié.

ModSecurity v3 ne gère pas de regex dans `ctl:ruleRemoveTargetByTag` (la règle est lue, mais jamais appliquée) : les champs sont donc listés un par un (`array_0`, `array_1`). Les dashboards ont 2 requêtes par panneau au plus. Si un panneau en a 3, ajouter `array_2` à la règle 1009, sinon Grafana reçoit un 403.

Les règles 1010 et 1012 viennent de l'identifiant d'une alerte, qui est dans l'URL de sa page (`Prometheus$\x1fetc\x1f...`). Elles ne s'appliquent qu'aux pages `/grafana/alerting/`.

**Les réponses 5xx.** La règle 950100 donne des points à toute réponse 5xx, et atteint seule le seuil sortant (4). Quand le backend était arrêté (502), le WAF bloquait après l'envoi des en-têtes et coupait la connexion au lieu de renvoyer l'erreur. Le `503` de `/api/health` était concerné de la même façon. Les autres règles sur les réponses restent actives.

## Logs

Tout sort sur stdout (`docker compose logs nginx`). L'audit log est en JSON.

Parties retirées de l'audit log, par rapport à la valeur par défaut `ABIJDEFHZ` :

| Partie | Contenu | Risque |
| --- | --- | --- |
| `B` | En-têtes de la requête | Cookie de session |
| `F` | En-têtes de la réponse | `Set-Cookie` de session |
| `I` | Corps de la requête | Mots de passe en clair |

La partie `H` est conservée : elle dit quelle règle a bloqué et pourquoi.

## Tests

`scripts/tests/verify-waf.sh` vérifie :

- que des attaques reçoivent un `403` : injection SQL, XSS, path traversal, inclusion de fichier distant, injection de commande ;
- que des requêtes normales passent, dont une apostrophe et un mot de passe avec des symboles ;
- qu'une autre origine n'est pas autorisée par le CORS.

Le script envoie `Host: localhost` : un en-tête `Host` avec une adresse IP ajoute des points (règle 920350). Les healthchecks font de même.

La CI le lance dans le job `integration`, sur la stack complète.

## Limites

- **CSRF.** CRS ne le détecte pas : une requête forgée ressemble à une requête normale. La protection vient de l'application (cookie `SameSite=Lax`, CORS).
- **WebSocket.** Le WAF voit la requête d'ouverture, pas les messages échangés ensuite.
- **Trafic hors nginx.** Prometheus (qui lit les métriques du backend), Mailpit et le webhook Stripe en développement (`stripe-cli` vers `backend:3000`) ne passent pas par le WAF. Prometheus n'a pas de port publié. Les ports de Mailpit le sont sur `127.0.0.1` uniquement. Grafana, lui, passe par nginx et le WAF.
- **Code OAuth dans le log d'accès.** L'URL du retour 42 contient `?code=...`. Le risque est accepté : le code ne sert qu'une fois, expire vite, et son échange exige le secret 42 que seul le backend connaît. Un code dont l'échange a échoué peut rester utilisable jusqu'à son expiration.
- **Données dans les logs.** La partie `H` et le log d'erreur peuvent reprendre le contenu d'un champ bloqué (un email, par exemple).
- **Exceptions Vite.** Les règles 1001 à 1003 et 1007 existent parce que le frontend tourne avec le serveur de dev. Un build de production permettrait de les revoir.
