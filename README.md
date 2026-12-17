In progress
Notion connect !

## Modules

> Section à compléter par l'équipe avec les autres modules et le total des points.

### Module of choice (majeur, 2 points) : paiement en ligne du buy-in avec Stripe

Réalisé par Frédéric. Détails techniques : [`docs/payments.md`](docs/payments.md).

**Pourquoi ce module.** L'application réserve des places de poker dans des casinos. Sans paiement, une réservation n'engage à rien : un joueur peut bloquer une place sans venir. En faisant payer les jetons (le buy-in) au moment de réserver, la place est garantie pour le casino, et le joueur n'a plus qu'à montrer sa réservation au floor pour recevoir ses jetons. Le sujet ne propose aucun module de paiement, d'où un module of choice.

**Défis techniques.**
- **Système distribué** : l'état d'un paiement vit chez Stripe, celui de la réservation dans notre base. Ils sont réconciliés par des **webhooks** asynchrones, la seule source de vérité (jamais la réponse du navigateur).
- **Sécurité** : la route webhook est publique ; chaque événement est authentifié par une **signature HMAC** vérifiée sur le body brut. Le backend ne voit jamais la carte (Stripe Elements), et refuse toute clé live.
- **Idempotence** : Stripe peut envoyer plusieurs fois le même événement. Chaque écriture est un update conditionnel sur le statut attendu, et chaque appel sensible porte une clé d'idempotence : un doublon ne change rien, jamais de double remboursement.
- **Courses et pannes** : un paiement peut réussir au moment où la réservation expire, Stripe peut être indisponible pendant une annulation. Aucun appel Stripe n'est fait dans une transaction ; un paiement arrivé trop tard est remboursé automatiquement, et une **tâche de rattrapage** (toutes les 5 minutes) reprend les remboursements échoués.
- **Cycle de vie complet** : création et mise à jour du paiement, refus et nouvel essai, confirmation, annulation du PaymentIntent à l'expiration, remboursement intégral (annulation, retard, no-show), historique côté joueur et côté casino avec totaux.

**Valeur pour le projet.** Le parcours de réservation devient réel : le casino est payé d'avance et protégé contre les places bloquées, le joueur est remboursé automatiquement quand il n'a pas reçu ses jetons, et le personnel suit l'encaissé et le remboursé de son casino.

**Pourquoi un module majeur.** Le module touche toute la chaîne (backend, contrats partagés, front, infrastructure avec `stripe-cli` dans Docker) et ajoute 4 routes, un webhook signé, deux tâches planifiées et une machine à états paiement / réservation. Il est couvert par des tests unitaires, des tests e2e avec de vraies signatures, et un script qui rejoue 7 scénarios de bout en bout contre l'API Stripe de test (`scripts/tests/stripe-test.sh`). Sa complexité vient moins de l'appel à Stripe que de la cohérence entre deux systèmes face aux doublons, aux pannes et aux courses.
