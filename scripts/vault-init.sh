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

if [ "$code" -eq 2 ]; then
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
		echo "Root Token is empty" >&2
		exit 1
	fi
	if [ ! -s "/vault/file/.key_unseal" ]; then
		echo "Error key lost remove volume and restart vault contener" >&2
		exit 1
	fi
	export VAULT_TOKEN="$TOKEN_ROOT"
	vault operator unseal "$(cat /vault/file/.key_unseal)"
	vault secrets enable -path=secret kv-v2
	code=$?
	if [ "$code" -ne 0 ]; then
		echo "Error impossible to create secret path" >&2
		exit 1
	fi
	for f in /vault/policies/*.hcl; do
		NAME_POLICY=$(basename "$f" .hcl)
		vault policy write "$NAME_POLICY" "$f" || { echo "Error: policy $NAME_POLICY" >&2; exit 1; }
	done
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
