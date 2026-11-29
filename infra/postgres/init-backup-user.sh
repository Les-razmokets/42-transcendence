#!/bin/sh
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v mdp="$BACKUP_DB_PASSWORD" <<'EOF'
CREATE ROLE backup_reader LOGIN PASSWORD :'mdp';
GRANT pg_read_all_data TO backup_reader;
EOF
