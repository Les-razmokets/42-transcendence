#! /bin/sh

TOKEN=$(vault write -field=token auth/approle/login role_id="$(cat /vault/approle/admin/role_id)" secret_id="$(cat /vault/approle/admin/secret_id)") || { echo "Error: unpossible to connect admin" >&2; exit 1; }

export VAULT_TOKEN="$TOKEN"
ask() {
	printf '%s : ' "$1" >&2
	stty -echo
	read -r value
	stty echo
	printf '\n' >&2
	echo "$value"
}

