#!/usr/bin/env bash
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-'EOSQL'
  SELECT 'CREATE DATABASE glucoscope_test OWNER glucoscope_app'
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'glucoscope_test')\gexec
EOSQL

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname glucoscope_test <<-'EOSQL'
  ALTER SCHEMA public OWNER TO glucoscope_app;
EOSQL
