#!/usr/bin/env bash
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_password="$APP_DB_PASSWORD" <<-'EOSQL'
  CREATE ROLE glucoscope_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'app_password';
  ALTER DATABASE glucoscope OWNER TO glucoscope_app;
  ALTER SCHEMA public OWNER TO glucoscope_app;
EOSQL
