#! /bin/sh

ask() {
	printf '%s : ' "$1" >&2
	stty -echo
	IFS= read -r value
	stty echo
	printf '\n' >&2
	printf '%s\n' "$value"
}

STRIPE_SECRET_KEY=$(ask "STRIPE_SECRET_KEY")
[ -z "$STRIPE_SECRET_KEY" ] && { echo "Error: STRIPE_SECRET_KEY is empty" >&2; exit 1; }

STRIPE_WEBHOOK_SECRET=$(ask "STRIPE_WEBHOOK_SECRET")
[ -z "$STRIPE_WEBHOOK_SECRET" ] && { echo "Error: STRIPE_WEBHOOK_SECRET is empty" >&2; exit 1; }

FORTY_TWO_SECRET=$(ask "FORTY_TWO_SECRET")
[ -z "$FORTY_TWO_SECRET" ] && { echo "Error: FORTY_TWO_SECRET is empty" >&2; exit 1; }

GRAFANA_ADMIN_PASSWORD=$(ask "GRAFANA_ADMIN_PASSWORD")
[ -z "$GRAFANA_ADMIN_PASSWORD" ] && { echo "Error: GRAFANA_ADMIN_PASSWORD is empty" >&2; exit 1; }
case "$GRAFANA_ADMIN_PASSWORD" in
	@*) echo "Error: GRAFANA_ADMIN_PASSWORD can't start with @" >&2;
	exit 1 ;;
esac


TOKEN=$(vault write -field=token auth/approle/login role_id="$(cat /vault/approle/admin/role_id)" secret_id="$(cat /vault/approle/admin/secret_id)") || { echo "Error: impossible to connect admin" >&2; exit 1; }
if [ -z "$TOKEN" ]; then
	echo "Error: Token admin empty" >&2
	exit 1
fi
export VAULT_TOKEN="$TOKEN"

vault kv put secret/stripe STRIPE_SECRET_KEY="$STRIPE_SECRET_KEY" || { echo "Error: impossible to create secret for stripe" >&2; vault token revoke -self; exit 1; }
vault kv put secret/grafana GRAFANA_ADMIN_PASSWORD="$GRAFANA_ADMIN_PASSWORD" || { echo "Error: impossible to create secret for grafana" >&2; vault token revoke -self; exit 1; }
vault kv patch secret/backend FORTY_TWO_SECRET="$FORTY_TWO_SECRET" STRIPE_WEBHOOK_SECRET="$STRIPE_WEBHOOK_SECRET" || { echo "Error: impossible to create secret for backend" >&2; vault token revoke -self; exit 1; }

vault token revoke -self || { echo "Error: impossible to revoke token admin" >&2; exit 1; }
