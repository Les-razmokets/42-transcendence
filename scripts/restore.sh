#! /bin/sh

set -eu

file="${1:-}"

if [ -z "$file" ]; then
	file=$(ls backups/mydatabase_*.bak 2>/dev/null | tail -n 1)
	if [ -z "$file" ]; then
	echo "Error: no backup found in backups/" >&2
	exit 1
	fi
fi

if [ ! -e "$file" ]; then
	echo "Error: file not found: $file" >&2
	exit 1
fi

if [ ! -s "$file" ]; then
	echo "Error: file is empty: $file" >&2
	exit 1
fi

if ! grep -q -- '-- PostgreSQL database dump complete' "$file"; then
	echo "Error: dump corrupted (missing completion marker): $file" >&2
	exit 1
fi

POSTGRES_DB=$(grep '^POSTGRES_DB=' .env | cut -d'=' -f2-)
printf "Type 'yes' to replace database '%s' with '%s' (run 'make backup' first if unsure): " "$POSTGRES_DB" "$file"
read -r confirm
if [ "$confirm" != "yes" ]; then
	echo "Restore cancelled."
	exit 1
fi

echo "restoring $file"

docker compose up -d --wait db
trap 'docker compose up -d backend' EXIT
docker compose stop backend
docker compose exec -T db sh -c 'export PGOPTIONS="-c client_min_messages=warning" &&
	tmp="${POSTGRES_DB}_restore" &&
	dropdb -U "$POSTGRES_USER" --force --if-exists "$tmp" &&
	createdb -U "$POSTGRES_USER" "$tmp" &&
	psql -q -U "$POSTGRES_USER" -d "$tmp" --single-transaction -v ON_ERROR_STOP=1 >/dev/null &&
	dropdb -U "$POSTGRES_USER" --force --if-exists "$POSTGRES_DB" &&
	psql -q -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$tmp\" RENAME TO \"$POSTGRES_DB\""' < "$file"

echo "Restore done ! Run 'make up' if other services are stopped"
