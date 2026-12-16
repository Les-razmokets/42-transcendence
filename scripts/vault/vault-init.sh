#! /bin/sh
umask 077

for i in $(seq 1 30); do
	vault status >/dev/null 2>&1
	code=$?
	[ "$code" -ne 1 ] && break
	echo "Waiting for Vault . . ."
	if [ "$i" -eq 30 ] ; then
		echo "Vault unreachable" >&2
		exit 1
	fi
	sleep 1
done

vault operator init -status >/dev/null 2>&1
code=$?
if [ "$code" -eq 1 ]; then
	echo "Error: vault can't be initialized" >&2
	exit 1
fi

if [ "$code" -eq 0 ]; then
	if [ ! -f /vault/file/cookie_file ]; then
		echo "Error: vault init failed, see docs/vault.md 'Repartir de zero'" >&2
		exit 1
	fi
fi


if [ "$code" -eq 2 ]; then
	rm -f /vault/file/cookie_file
	INIT=$(vault operator init -key-shares=1 \
		 -key-threshold=1)
	UNSEAL_KEY=$(echo "$INIT" | grep "Unseal Key 1" | awk '{print $4}')
	TOKEN_ROOT=$(echo "$INIT" | grep "Initial Root Token" | awk '{print $4}')
	if [ -z "$UNSEAL_KEY" ]; then
		echo "Unseal Key 1 is empty" >&2
		exit 1
	fi
	echo "$UNSEAL_KEY" > /vault/file/.key_unseal || { echo "Error: can't write key" >&2; exit 1; }
	if [ -z "$TOKEN_ROOT" ]; then
		echo "ROOT_TOKEN is empty" >&2
		exit 1
	fi
	if [ ! -s "/vault/file/.key_unseal" ]; then
		echo "Error key lost remove volume and restart vault contener" >&2
		exit 1
	fi
	export VAULT_TOKEN="$TOKEN_ROOT"
	vault operator unseal "$(cat /vault/file/.key_unseal)" || { echo "Error: can't unseal by this key" >&2 ; exit 1; }
	for i in $(seq 1 15); do
		if wget --spider -q http://vault:8200/v1/sys/health >&2; then
			break
		fi
		if [ "$i" -eq 15 ]; then
			echo "Error: healthcheck after unseal" >&2
			exit 1
		fi
		sleep 1
	done
	vault secrets enable -path=secret kv-v2 || { echo "Error: can't enable secret path" >&2 ; exit 1; }
	vault auth enable approle || { echo "Error: can't enable approle" >&2 ; exit 1; }
	for f in /vault/policies/*.hcl; do
		NAME_POLICY=$(basename "$f" .hcl)
		vault policy write "$NAME_POLICY" "$f" || { echo "Error: policy $NAME_POLICY" >&2; exit 1; }
		vault write auth/approle/role/"$NAME_POLICY" token_policies="$NAME_POLICY" \
		token_ttl=15m token_max_ttl=1h || { echo "Error: can't administer role $NAME_POLICY" >&2; exit 1; }
		ROLE_ID=$(vault read -field=role_id auth/approle/role/"$NAME_POLICY"/role-id)
		if [ -z "$ROLE_ID" ]; then
			echo "ROLE_ID is empty" >&2
			exit 1
		fi
		SECRET_ID=$(vault write -f -field=secret_id auth/approle/role/"$NAME_POLICY"/secret-id)
		if [ -z "$SECRET_ID" ]; then
			echo "SECRET_ID is empty" >&2
			exit 1
		fi
		echo "$ROLE_ID" > /vault/approle/"$NAME_POLICY"/role_id || { echo "Error: Unable to write role_id" >&2; exit 1; }
		echo "$SECRET_ID" > /vault/approle/"$NAME_POLICY"/secret_id || { echo "Error: Unable to write secret_id" >&2; exit 1; }
		case "$NAME_POLICY" in
			grafana) OWNER=472 ;;
			postgres-exporter) OWNER=65534 ;;
			backup) OWNER="$HOST_UID" ;;
			db) OWNER=70 ;;
			create-monitoring-role|backend|stripe-cli) OWNER=100 ;;
			admin) OWNER=0 ;;
			*) echo "Error: no owner for role $NAME_POLICY" >&2; exit 1 ;;
		esac
		chown "$OWNER" /vault/approle/"$NAME_POLICY"/role_id /vault/approle/"$NAME_POLICY"/secret_id \
			|| { echo "Error: can't chown $NAME_POLICY" >&2; exit 1; }
	done
	gen() { head -c 32 /dev/urandom | base64 | tr -d '/+=\n'; }
	vault kv put secret/db POSTGRES_PASSWORD="$(gen)" || { echo "Error : impossible to write in secret/db" >&2; exit 1; }
	vault kv put secret/backup BACKUP_DB_PASSWORD="$(gen)" || { echo "Error : impossible to write in secret/backup" >&2; exit 1; }
	vault kv put secret/metrics-db METRICS_DB_PASSWORD="$(gen)" || { echo "Error : impossible to write in secret/metrics-db" >&2; exit 1; }
	vault kv put secret/grafana GRAFANA_ADMIN_PASSWORD="$(gen)" || { echo "Error : impossible to write in secret/grafana" >&2; exit 1; }
	vault kv put secret/backend JWT_SECRET="$(gen)" OAUTH_PENDING_SECRET="$(gen)" FORTY_TWO_SECRET="run_make_vault_secrets" STRIPE_WEBHOOK_SECRET="whsec_run_make_vault_secrets_$(gen)" || { echo "Error : impossible to write in secret/backend" >&2; exit 1; }
	vault kv put secret/stripe STRIPE_SECRET_KEY="sk_test_run_make_vault_secrets" || { echo "Error: impossible to create secret for stripe" >&2; exit 1; }
	vault token revoke -self || { echo "Error: impossible to revoke token root" >&2; exit 1; }
	unset VAULT_TOKEN
	echo "INIT_STATUS: OK" > /vault/file/cookie_file || { echo "Error: impossible to create cookie_file" >&2; exit 1; }
fi

while true; do
	vault status >/dev/null 2>&1
	code=$?
	if [ "$code" -eq 2 ]; then
		if [ ! -s "/vault/file/.key_unseal" ]; then
			echo "Error key lost remove volume and restart vault contener" >&2
			exit 1
		fi
		vault operator unseal "$(cat /vault/file/.key_unseal)"
	fi
	sleep 10
done
