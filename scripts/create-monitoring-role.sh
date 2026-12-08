#! /bin/sh

set -eu

PGPASSWORD="$POSTGRES_PASSWORD" psql -v ON_ERROR_STOP=1 -h db -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v mdp="$METRICS_DB_PASSWORD" <<'EOF'
SELECT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'metrics_reader') AS role_exists \gset
\if :role_exists
ALTER ROLE metrics_reader LOGIN PASSWORD :'mdp';
\else
CREATE ROLE metrics_reader LOGIN PASSWORD :'mdp';
GRANT pg_monitor TO metrics_reader;
\endif
EOF
