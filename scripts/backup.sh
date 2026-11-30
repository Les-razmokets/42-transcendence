#! /bin/sh

set -eu

export PGPASSWORD="$BACKUP_DB_PASSWORD"
PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -h db -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v mdp="$BACKUP_DB_PASSWORD" <<'EOF'
SELECT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'backup_reader') AS role_exists \gset
\if :role_exists
\else
CREATE ROLE backup_reader LOGIN PASSWORD :'mdp';
GRANT pg_read_all_data TO backup_reader;
\endif
EOF

while true; do
if pg_dump -h db -U backup_reader -d "$POSTGRES_DB" > /backups/en_cours.tmp &&
	mv /backups/en_cours.tmp ./backups/mydatabase_$(date -u +%Y%m%d_%H%M%S).bak &&
	ls -r /backups/mydatabase_*.bak | tail -n +31 | xargs -r rm; then
	echo "backup ok on $(date -u +%Y%m%d_%H%M%S)"
else
	echo "backup failed on $(date -u +%Y%m%d_%H%M%S)"
fi
	sleep 86400
done
