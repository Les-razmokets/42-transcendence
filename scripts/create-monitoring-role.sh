#! /bin/sh

set -eu

PGPASSWORD="$(cat /run/secrets/db_password)" psql -v ON_ERROR_STOP=1 -h db -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v mdp="$(cat /run/secrets/metrics_db_password)" <<'EOF'
SELECT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'metrics_reader') AS role_exists \gset
\if :role_exists
ALTER ROLE metrics_reader LOGIN PASSWORD :'mdp';
\else
CREATE ROLE metrics_reader LOGIN PASSWORD :'mdp';
GRANT pg_monitor TO metrics_reader;
\endif
EOF
