# Paiement Stripe

Le joueur paie ses jetons (le **buy-in**) en ligne au moment de réserver sa place. À son arrivée, le floor le marque `SEATED` et lui remet ses jetons. Ce document explique le fonctionnement, la configuration et les tests. Rédigé avec l'aide d'une IA (Claude), à relire et valider par l'équipe.

> [!NOTE]
> Les routes et leurs codes d'erreur sont dans [`docs/api.md`](api.md#paiements). Les schémas de réponse sont dans `shared/src/payments.ts`.

## Sommaire

1. [Principes](#1-principes)
2. [Parcours d'un paiement](#2-parcours-dun-paiement)
3. [Remboursements](#3-remboursements)
4. [Configuration](#4-configuration)
5. [Tester](#5-tester)
6. [Où est le code](#6-où-est-le-code)

---

## 1. Principes

- **PaymentIntent**, pas Stripe Checkout : le front affiche le formulaire de carte (Stripe Elements) dans notre page, le backend ne voit jamais la carte.
- **Devise CHF**, montants en **centimes** (`Int`). 500 CHF = `50000`.
- **Montant choisi par le joueur**, borné par la table : de **50** à **150 big blinds**, par pas de **5 big blinds** (`buyInLimits(bigBlind)` dans `shared`, utilisé par le front et le back). Table 5/10 : de 50 000 à 150 000 centimes, par pas de 5 000.
- **La source de vérité est le webhook**, jamais la réponse du front. Une réservation ne passe en `CONFIRMED` que quand Stripe nous l'annonce par un événement signé.
- **Jamais d'appel Stripe dans une transaction Prisma** : d'abord la base, puis Stripe. Les webhooks et une tâche de rattrapage réconcilient les deux.
- **Tout est rejouable** : Stripe peut envoyer deux fois le même événement, une tâche planifiée peut repasser sur le même paiement. Chaque écriture est un `update` conditionnel sur le statut attendu, et chaque remboursement porte une clé d'idempotence. Un doublon ne change rien.

## 2. Parcours d'un paiement

```mermaid
sequenceDiagram
    participant J as Joueur (front)
    participant B as Backend
    participant S as Stripe
    J->>B: POST /api/reservations
    B-->>J: 201 Reservation PENDING_PAYMENT (15 min pour payer)
    J->>B: POST /api/reservations/:id/payment { amount }
    B->>S: paymentIntents.create, clé d'idempotence pi-<reservationId><br/>(update si le montant change)
    B-->>J: 201 { clientSecret, amount, expiresAt, currency }
    J->>S: stripe.confirmPayment(clientSecret) (Elements)
    S->>B: webhook payment_intent.succeeded (signé)
    B->>B: Payment SUCCEEDED + Reservation CONFIRMED (une transaction)
```

### États d'un `Payment`

| Statut | Signification |
|---|---|
| `PENDING` | PaymentIntent créé, en attente du paiement |
| `FAILED` | Paiement refusé (le joueur peut réessayer tant que la réservation n'a pas expiré), ou intent annulé à l'expiration |
| `SUCCEEDED` | Argent encaissé |
| `REFUNDED` | Argent rendu (`refundedAt` rempli) |

### Événements traités par le webhook

| Événement | Effet |
|---|---|
| `payment_intent.succeeded` | Payment `PENDING` ou `FAILED` → `SUCCEEDED` (`paidAt`, et `amount` recopié depuis `amount_received`, le montant réellement encaissé), et Reservation `PENDING_PAYMENT` → `CONFIRMED`, dans une transaction. Si la réservation n'est plus en attente (expirée entre-temps) : remboursement automatique |
| `payment_intent.payment_failed` | Payment `PENDING` → `FAILED`. La réservation reste `PENDING_PAYMENT` : le joueur peut réessayer, y compris sur le même intent. Un échec arrivé après un succès ne l'écrase jamais |
| `charge.refunded` | Payment `SUCCEEDED` → `REFUNDED` (`refundedAt`, `stripeRefundId`). Couvre aussi les remboursements faits à la main depuis le dashboard Stripe : l'id du remboursement est alors demandé à Stripe, et une réservation encore `CONFIRMED` passe en `CANCELLED` (argent rendu = pas de jetons, le floor ne peut plus l'installer) |
| Autre | Loggé puis ignoré, réponse 200 |

Le webhook répond **400** si l'en-tête `Stripe-Signature` manque ou ne correspond pas au body brut. Sinon il répond **200**, même pour un intent inconnu, pour que Stripe ne renvoie pas l'événement en boucle. Une erreur interne (base indisponible) donne 500 : Stripe renvoie alors l'événement plus tard.

## 3. Remboursements

Règle : **le joueur est remboursé en totalité s'il n'a pas reçu ses jetons**. Ce sont des jetons achetés, pas des frais de réservation.

| Situation | Remboursé ? | Déclenché par |
|---|---|---|
| Annulation par le joueur (`CONFIRMED` → `CANCELLED`) | Oui | `DELETE /api/reservations/:id`, juste après l'annulation |
| Paiement arrivé après l'expiration (`EXPIRED`) | Oui | Webhook `payment_intent.succeeded` |
| No-show (`NO_SHOW`, cron ou floor) | Oui | Tâche de rattrapage (5 min max) |
| Remboursement fait par le staff dans le dashboard Stripe | Déjà fait | Webhook `charge.refunded`, qui annule la réservation si elle est encore `CONFIRMED` |
| Joueur installé ou parti (`SEATED`, `COMPLETED`) | **Non** | Les jetons ont été remis. L'échange contre de l'argent se fait en caisse, hors de l'appli |

Toutes ces voies passent par la même méthode, `PaymentsService.refundIfOrphan()`. Elle ne rembourse que si le paiement est `SUCCEEDED`, n'a pas encore de `stripeRefundId`, et que la réservation est `EXPIRED`, `CANCELLED` ou `NO_SHOW`. La clé d'idempotence `refund-<paymentIntentId>` empêche Stripe de rembourser deux fois.

**Si Stripe est indisponible**, l'annulation du joueur réussit quand même : l'erreur est loggée et la **tâche de rattrapage** (`PaymentsScheduler`, toutes les 5 minutes) rembourse tous les paiements `SUCCEEDED` sans remboursement dont la réservation est `EXPIRED`, `CANCELLED` ou `NO_SHOW`.

**Expiration sans paiement** : quand le cron passe une réservation en `EXPIRED`, il annule aussi son PaymentIntent encore ouvert (`paymentIntents.cancel`) et passe le Payment en `FAILED`. Le joueur ne peut plus payer une place qu'il n'a plus. Si l'annulation échoue parce que le paiement vient de réussir, le webhook rembourse. Si elle échoue parce que Stripe est indisponible, `PaymentsScheduler` la retente toutes les 5 minutes pour les paiements encore `PENDING` d'une réservation `EXPIRED`.

## 4. Configuration

### Secrets (Vault)

Ces deux secrets ne sont pas dans le `.env` : ils sont dans Vault, et se saisissent avec `make vault-secrets` (voir `docs/vault.md`).

| Secret | Rôle |
|---|---|
| `STRIPE_SECRET_KEY` | Clé secrète **de test** (`sk_test_…`), dashboard Stripe > Développeurs > Clés API |
| `STRIPE_WEBHOOK_SECRET` | Secret de signature des webhooks (`whsec_…`), voir ci-dessous |

Au premier lancement, Vault contient des fausses valeurs : le backend démarre, mais les paiements ne marchent pas tant que `make vault-secrets` n'a pas été lancé. La clé publique du front, `VITE_STRIPE_PUBLISHABLE_KEY` (`pk_test_…`), reste dans le `.env` : elle n'est pas secrète.

Le backend refuse de démarrer si l'une des deux manque ou n'a pas le bon préfixe (`backend/src/payments/stripe.config.ts`). **Une clé live (`sk_live_…`) est refusée exprès** : le projet ne tourne qu'en mode test, aucun argent réel ne circule. Le webhook a besoin du **body brut** pour vérifier la signature : `rawBody: true` dans `backend/src/main.ts`.

### Recevoir les webhooks en local

Stripe ne peut pas joindre `localhost`. Le service `stripe-cli` de `docker-compose.yml` écoute les événements de notre compte de test et les renvoie au backend (`backend:3000/api/payments/webhook`). Il est dans le profil `stripe` :

```bash
docker compose --profile stripe up -d stripe-cli
docker compose logs stripe-cli --tail 5
```

`stripe-cli` lit sa clé dans Vault : il ne démarre qu'avec une vraie `sk_test_…`. Avec la fausse valeur du premier lancement, il redémarre en boucle (`401`).

Le log affiche `Your webhook signing secret is whsec_…` : c'est la valeur de `STRIPE_WEBHOOK_SECRET`. Si l'équipe l'a déjà, on le saisit avec les autres clés, en un seul `make vault-secrets`. Sinon, comme il faut déjà la clé API pour l'obtenir, on lance `make vault-secrets` deux fois : d'abord en laissant le webhook vide, puis avec le vrai (voir « Obtenir le `STRIPE_WEBHOOK_SECRET` » dans `docs/vault.md`). `make vault-secrets` relance lui-même le backend. Le secret reste le même tant que la clé API ne change pas.

Sur un serveur joignable depuis internet, on pourrait remplacer `stripe-cli` par un endpoint déclaré dans le dashboard Stripe (URL publique `/api/payments/webhook`, événements `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`) et utiliser le secret qu'il donne. Ce n'est pas le cas du projet.

## 5. Tester

### Tests automatiques

| Fichier | Contenu |
|---|---|
| `backend/src/payments/tests/payments.service.spec.ts` | Unitaires, Prisma et Stripe simulés : création, webhook, remboursements, rattrapage, historique |
| `backend/src/payments/tests/payments.scheduler.spec.ts` | Tâche de rattrapage |
| `backend/test/payments.e2e-spec.ts` | `POST /api/reservations/:id/payment` par HTTP |
| `backend/test/payments-webhook.e2e-spec.ts` | Webhook avec de **vraies signatures** (calculées en local par la librairie Stripe), cycle complet jusqu'à `REFUNDED`, historique et droits d'accès |

Aucun de ces tests n'appelle Stripe : ils tournent en CI sans réseau ni vraie clé.

Pour les lancer à la main :

```bash
docker compose run --build --rm backend npm test           # unitaires
docker compose run --build --rm backend npm run test:e2e   # e2e
```

Attention : les tests e2e utilisent la base de dev et y écrivent des données.

### De bout en bout contre Stripe (mode test)

`scripts/tests/stripe-test.sh` rejoue un scénario complet contre la stack lancée (`make up` + `stripe-cli`) : il crée le joueur `stripe-test@dev.local`, réserve une place libre, crée le paiement, le confirme avec une carte de test, puis vérifie l'état final en base et chez Stripe.

```bash
scripts/tests/stripe-test.sh pay      # paiement réussi          -> CONFIRMED | SUCCEEDED
scripts/tests/stripe-test.sh fail     # carte refusée            -> PENDING_PAYMENT | FAILED
scripts/tests/stripe-test.sh retry    # refus puis succès        -> CONFIRMED | SUCCEEDED
scripts/tests/stripe-test.sh cancel   # annulation du joueur     -> CANCELLED | REFUNDED
scripts/tests/stripe-test.sh late     # payé après expiration    -> EXPIRED | REFUNDED
scripts/tests/stripe-test.sh expire   # pas payé, cron 1 min     -> EXPIRED | FAILED, intent annulé
scripts/tests/stripe-test.sh noshow   # no-show, cron 5 min      -> NO_SHOW | REFUNDED
scripts/tests/stripe-test.sh all      # tout (environ 7 minutes)
```

Le script annule en SQL les réservations actives du joueur de test avant chaque scénario (une seule réservation active par joueur et par jour). Il n'utilise que le mode test : aucun argent réel.

### Cartes de test

| Carte | Résultat |
|---|---|
| `4242 4242 4242 4242` (`pm_card_visa`) | Paiement accepté |
| `4000 0000 0000 0002` (`pm_card_chargeDeclined`) | Paiement refusé |

N'importe quelle date future et n'importe quel CVC. Liste complète : https://docs.stripe.com/testing.

## 6. Où est le code

| Fichier | Rôle |
|---|---|
| `backend/src/payments/stripe.service.ts` | Client Stripe et secret du webhook |
| `backend/src/payments/payments.service.ts` | Création, webhook, remboursements, annulation des intents, historique |
| `backend/src/payments/payments.controller.ts` | `POST /reservations/:id/payment`, `GET /payments/me` |
| `backend/src/payments/payments-webhook.controller.ts` | `POST /payments/webhook` (public, signature vérifiée) |
| `backend/src/payments/casino-payments.controller.ts` | `GET /casinos/:casinoId/payments` |
| `backend/src/payments/utils/payments.scheduler.ts` | Rattrapage des remboursements et des annulations d'intents, toutes les 5 minutes |
| `backend/src/reservations/reservations.service.ts` | `cancel()` rembourse, `expirePendingPayments()` annule les intents |
| `shared/src/payments.ts` | Schémas de réponse et règle du buy-in |
