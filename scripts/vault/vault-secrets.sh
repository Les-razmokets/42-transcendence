#! /bin/sh

ask() {
	printf '%s : ' "$1" >&2
	stty -echo
	IFS= read -r value
	stty echo
	printf '\n' >&2
	printf '%s\n' "$value"
}

check() {
	case "$2" in
		"$3"*) ;;
		*) echo "Error: $1 must start with $3" >&2; exit 1 ;;
	esac
	case "$2" in
		*[!A-Za-z0-9_-]*) echo "Error: $1 contains a forbidden character" >&2; exit 1 ;;
	esac
}

STRIPE_SECRET_KEY=$(ask "STRIPE_SECRET_KEY")
check STRIPE_SECRET_KEY "$STRIPE_SECRET_KEY" sk_test_

STRIPE_WEBHOOK_SECRET=$(ask "STRIPE_WEBHOOK_SECRET (empty = keep placeholder)")
if [ -n "$STRIPE_WEBHOOK_SECRET" ]; then
	check STRIPE_WEBHOOK_SECRET "$STRIPE_WEBHOOK_SECRET" whsec_
fi

FORTY_TWO_SECRET=$(ask "FORTY_TWO_SECRET")
check FORTY_TWO_SECRET "$FORTY_TWO_SECRET" s-s4t2ud-


TOKEN=$(vault write -field=token auth/approle/login role_id="$(cat /vault/approle/admin/role_id)" secret_id="$(cat /vault/approle/admin/secret_id)") || { echo "Error: impossible to connect admin" >&2; exit 1; }
if [ -z "$TOKEN" ]; then
	echo "Error: Token admin empty" >&2
	exit 1
fi
export VAULT_TOKEN="$TOKEN"

vault kv put secret/stripe STRIPE_SECRET_KEY="$STRIPE_SECRET_KEY" \
		|| { echo "Error: impossible to create secret for stripe" >&2; vault token revoke -self; exit 1; }
	
if [ -n "$STRIPE_WEBHOOK_SECRET" ]; then
	vault kv patch secret/backend FORTY_TWO_SECRET="$FORTY_TWO_SECRET" STRIPE_WEBHOOK_SECRET="$STRIPE_WEBHOOK_SECRET" \
		|| { echo "Error: impossible to create secret for backend" >&2; vault token revoke -self; exit 1; }
else
	vault kv patch secret/backend FORTY_TWO_SECRET="$FORTY_TWO_SECRET" \
		|| { echo "Error: impossible to create secret for backend" >&2; vault token revoke -self; exit 1; }
fi

vault token revoke -self || { echo "Error: impossible to revoke token admin" >&2; exit 1; }
