#!/usr/bin/env bash
# Scénarios de paiement Stripe de bout en bout, contre la stack de dev (make up).
# Chaque scénario crée une réservation sur une place libre et un PaymentIntent
# pour le joueur de test, puis vérifie l'état final en base et chez Stripe.
#
# Usage : scripts/tests/stripe-test.sh <scenario>   (depuis la racine du repo)
#   pay      paiement réussi                     -> CONFIRMED | SUCCEEDED
#   fail     carte refusée                       -> PENDING_PAYMENT | FAILED
#   retry    refus puis nouvel essai réussi      -> CONFIRMED | SUCCEEDED
#   cancel   paiement puis annulation du joueur  -> CANCELLED | REFUNDED
#   late     paiement après expiration           -> EXPIRED | REFUNDED
#   expire   pas de paiement, cron d'expiration  -> EXPIRED | FAILED, intent canceled
#   noshow   paiement puis no-show (cron 5 min)  -> NO_SHOW | REFUNDED
#   all      tous les scénarios à la suite
#
# Prérequis : stack lancée avec le profil stripe (service stripe-cli).
# Mode test Stripe uniquement : cartes pm_card_*, aucun argent réel.

set -euo pipefail
cd "$(dirname "$0")/../.."

API=${API:-https://localhost:8443/api}
PW='Dev-pass-1234!'
# Un seul joueur, réutilisé : /auth/register est limité à 3 appels par minute
EMAIL=stripe-test@dev.local
AMOUNT=50000 # 500 CHF : buy-in valide sur une table 5/10 (50 à 150 BB)
JAR=$(mktemp)
trap 'rm -f "$JAR"' EXIT

set -a
# shellcheck disable=SC1091
source <(grep -E '^POSTGRES_(USER|DB)=' .env)
set +a

# Affiche un message en rouge.
red() { printf '\033[31m%s\033[0m\n' "$*"; }
# Affiche un message en vert.
green() { printf '\033[32m%s\033[0m\n' "$*"; }
# Affiche une étape du scénario en gris.
step() { printf '\033[2m  · %s\033[0m\n' "$*"; }

# Exécute une requête SQL dans la base de dev et renvoie le résultat brut.
q() {
  docker compose exec -T db psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "$1"
}

# Lance une commande Stripe CLI dans le conteneur, avec la clé lue dans les secrets.
stripe() {
  docker compose exec -T stripe-cli sh -c "STRIPE_API_KEY=\"\$(cat /run/secret/stripe_api_key)\" stripe $*"
}

# Renvoie « statut réservation|statut paiement » de la réservation en cours.
state() {
  q "select r.status || '|' || p.status from \"Reservation\" r join \"Payment\" p on p.\"reservationId\" = r.id where r.id = '$RID'"
}

# Renvoie le statut de l'intent en cours chez Stripe.
intent_status() {
  stripe payment_intents retrieve "$PI" | grep -oE '^  "status": "[a-z_]+"' | cut -d'"' -f4
}

# Attend que state() vaille $1 (webhook / cron asynchrones), $2 secondes max.
wait_state() {
  local expected=$1 timeout=${2:-20} current=""
  for _ in $(seq "$timeout"); do
    current=$(state)
    [ "$current" = "$expected" ] && return 0
    sleep 1
  done
  red "    attendu $expected, obtenu ${current:-<rien>}"
  return 1
}

# Seed si la base est vide, joueur de test inscrit si besoin, une seule
# connexion par lancement (/auth/login est limité à 5 appels par minute).
login() {
  if [ "$(q 'select count(*) from "Seat"')" = "0" ]; then
    step "base vide : make seed"
    make -s seed >/dev/null
  fi
  if [ "$(q "select count(*) from \"User\" where email = '$EMAIL'")" = "0" ]; then
    step "inscription de $EMAIL"
    curl -sfk -X POST "$API/auth/register" -H 'content-type: application/json' \
      -d "{\"pseudo\":\"stripe-test\",\"email\":\"$EMAIL\",\"firstName\":\"Stripe\",\"lastName\":\"Test\",\"birthDate\":\"1990-01-01\",\"password\":\"$PW\"}" \
      -o /dev/null || { red "  inscription refusée (429 ? attendre 1 min)"; exit 1; }
  fi
  curl -sfk -c "$JAR" -X POST "$API/auth/login" -H 'content-type: application/json' \
    -d "{\"email\":\"$EMAIL\",\"password\":\"$PW\"}" -o /dev/null \
    || { red "  connexion refusée (429 ? attendre 1 min)"; exit 1; }
}

# Réservation demain soir + PaymentIntent pour le joueur de test. Remplit RID et PI.
setup() {
  # Un joueur n'a qu'une réservation active par jour : on libère la précédente.
  # (Si elle était payée, le cron de remboursement la remboursera : mode test.)
  q "update \"Reservation\" set status = 'CANCELLED', \"cancelledAt\" = now()
    where \"userId\" = (select id from \"User\" where email = '$EMAIL')
      and status in ('PENDING_PAYMENT', 'CONFIRMED', 'SEATED')" >/dev/null
  # Demain 18h UTC : casino ouvert, moins de 7 jours
  local arrival
  arrival=$(date -u -d 'tomorrow 18:00' +%Y-%m-%dT%H:%M:%SZ)
  local seat
  seat=$(q "select s.id from \"Seat\" s join \"PokerTable\" t on t.id = s.\"tableId\"
    where s.\"deletedAt\" is null and t.\"deletedAt\" is null and t.\"bigBlind\" = 10
      and not exists (select 1 from \"Reservation\" r where r.\"seatId\" = s.id
        and r.status in ('PENDING_PAYMENT', 'CONFIRMED', 'SEATED'))
    order by random() limit 1")
  [ -n "$seat" ] || { red "  aucune place libre sur une table 5/10 : make re && make seed"; exit 1; }
  # No -f and `|| true`: on an API error (409, 429, backend restarting) we
  # want its body printed below, not a silent exit from `set -e`.
  local body
  body=$(curl -sk -b "$JAR" -X POST "$API/reservations" -H 'content-type: application/json' \
    -d "{\"seatId\":\"$seat\",\"arrivalAt\":\"$arrival\"}" || true)
  RID=$(echo "$body" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4 || true)
  [ -n "$RID" ] || { red "  POST /reservations : ${body:-pas de réponse}"; return 1; }
  body=$(curl -sk -b "$JAR" -X POST "$API/reservations/$RID/payment" -H 'content-type: application/json' \
    -d "{\"amount\":$AMOUNT}" || true)
  PI=$(echo "$body" | grep -o 'pi_[A-Za-z0-9]*' | head -1 || true)
  [ -n "$PI" ] || { red "  POST /reservations/$RID/payment : ${body:-pas de réponse}"; return 1; }
  step "réservation $RID, intent $PI"
}

# Confirme le paiement avec la carte de test donnée (Visa valide par défaut).
pay() {
  local card=${1:-pm_card_visa}
  stripe payment_intents confirm "$PI" --payment-method "$card" \
    -d return_url=https://localhost:8443 >/dev/null 2>&1 || true
}

# Paiement réussi : la réservation est confirmée.
scenario_pay() {
  setup || return 1
  pay
  wait_state 'CONFIRMED|SUCCEEDED'
}

# Carte refusée : la réservation reste en attente de paiement.
scenario_fail() {
  setup || return 1
  pay pm_card_chargeDeclined
  wait_state 'PENDING_PAYMENT|FAILED'
}

# Carte refusée puis nouvel essai réussi sur le même intent.
scenario_retry() {
  setup || return 1
  pay pm_card_chargeDeclined
  wait_state 'PENDING_PAYMENT|FAILED'
  step "nouvel essai sur le même intent"
  pay
  wait_state 'CONFIRMED|SUCCEEDED'
}

# Le joueur annule après avoir payé : il est remboursé.
scenario_cancel() {
  setup || return 1
  pay
  wait_state 'CONFIRMED|SUCCEEDED'
  step "DELETE /reservations/$RID"
  local code
  code=$(curl -sk -b "$JAR" -X DELETE "$API/reservations/$RID" -o /dev/null -w '%{http_code}')
  [ "$code" = "200" ] || { red "    DELETE a répondu $code"; return 1; }
  wait_state 'CANCELLED|REFUNDED'
}

# Paiement arrivé après expiration : il est remboursé.
scenario_late() {
  setup || return 1
  step "réservation forcée en EXPIRED avant le paiement"
  q "update \"Reservation\" set status = 'EXPIRED' where id = '$RID'" >/dev/null
  pay
  wait_state 'EXPIRED|REFUNDED'
}

# Aucun paiement : le cron expire la réservation et annule l'intent.
scenario_expire() {
  setup || return 1
  step "createdAt reculé de 16 min, attente du cron d'expiration (1 min)"
  q "update \"Reservation\" set \"createdAt\" = now() - interval '16 minutes' where id = '$RID'" >/dev/null
  wait_state 'EXPIRED|FAILED' 75
  local status
  status=$(intent_status)
  [ "$status" = "canceled" ] || { red "    intent $status, attendu canceled"; return 1; }
}

# Joueur absent après paiement : le cron le rembourse.
scenario_noshow() {
  setup || return 1
  pay
  wait_state 'CONFIRMED|SUCCEEDED'
  step "réservation forcée en NO_SHOW, attente du cron de remboursement (5 min max)"
  q "update \"Reservation\" set status = 'NO_SHOW' where id = '$RID'" >/dev/null
  wait_state 'NO_SHOW|REFUNDED' 330
}

# Lance un scénario et affiche son résultat.
run() {
  echo "▶ $1"
  if "scenario_$1"; then green "  ✓ $1"; else red "  ✗ $1"; return 1; fi
}

SCENARIOS=(pay fail retry cancel late expire noshow)
case "${1:-}" in
  all | pay | fail | retry | cancel | late | expire | noshow) login ;;
esac
case "${1:-}" in
  all)
    failed=0
    for s in "${SCENARIOS[@]}"; do run "$s" || failed=1; done
    exit $failed
    ;;
  pay | fail | retry | cancel | late | expire | noshow) run "$1" ;;
  *)
    sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
