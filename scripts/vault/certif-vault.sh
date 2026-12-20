#! /bin/sh

set -e
umask 077

KEY=/vault/key-tls/vault.key
CRT=/vault/cert-tls/vault.crt

if [ -f "$KEY" ] && [ -f "$CRT" ]; then
	echo "Certificate already exists"
	exit 0
fi

apk add --no-cache openssl
openssl req -x509 -newkey rsa:2048 -keyout "$KEY" -out "$CRT" -days 3650 -noenc -subj '/CN=vault' -addext 'subjectAltName=DNS:vault'

chown 100:1000 "$KEY"

chmod 400 "$KEY"
chmod 444 "$CRT"
