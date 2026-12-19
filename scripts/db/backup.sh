#! /bin/sh

set -eu

umask 077
backup_pw=$(cat /run/secrets/backup_db_password)
db_pw=$(cat /run/secrets/db_password)
[ -n "$backup_pw" ] && [ -n "$db_pw" ] || { echo "Error: empty secret file" >&2; exit 1; }
export PGPASSWORD="$backup_pw"
PGPASSWORD="$db_pw" psql -v ON_ERROR_STOP=1 -h db -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v mdp="$backup_pw" <<'EOF'
SELECT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'backup_reader') AS role_exists \gset
\if :role_exists
ALTER ROLE backup_reader LOGIN PASSWORD :'mdp';
\else
CREATE ROLE backup_reader LOGIN PASSWORD :'mdp';
GRANT pg_read_all_data TO backup_reader;
\endif
EOF

while true; do
if [ "$(psql -h db -U backup_reader -d "$POSTGRES_DB" -tAc 'SELECT EXISTS (SELECT 1 FROM "User")')" != "t" ]; then
	echo "Backup skipped: empty database"
	sleep 300
	continue
fi
tmp=$(mktemp /backups/en_cours.XXXXXX)
if pg_dump -h db -U backup_reader -d "$POSTGRES_DB" > "$tmp" &&
	mv "$tmp" /backups/mydatabase_$(date -u +%Y%m%d_%H%M%S).bak &&
	ls -r /backups/mydatabase_*.bak | tail -n +31 | xargs -r rm; then
	echo "backup ok on $(date -u +%Y%m%d_%H%M%S)"
else
	echo "backup failed on $(date -u +%Y%m%d_%H%M%S)"
fi
	sleep 86400
done
