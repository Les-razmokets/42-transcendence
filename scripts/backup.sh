#! /bin/sh

set -eu

export PGPASSWORD="$POSTGRES_PASSWORD"


while true; do
if pg_dump -h db -U "$POSTGRES_USER" -d "$POSTGRES_DB" > /backups/en_cours.tmp &&
	mv /backups/en_cours.tmp ./backups/mydatabase_$(date -u +%Y%m%d_%H%M%S).bak &&
	ls -r /backups/mydatabase_*.bak | tail -n +31 | xargs -r rm; then
	echo "backup ok on $(date -u +%Y%m%d_%H%M%S)"
else
	echo "backup failed on $(date -u +%Y%m%d_%H%M%S)"
fi
	sleep 86400
done
