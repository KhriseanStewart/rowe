#!/usr/bin/env bash
# Applies Rowe's Supabase migrations to a throwaway database and runs the SQL
# checks in supabase/tests. Needs psql and a local Postgres 15+ with pgvector.
#
#   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres scripts/test-supabase-sql.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
admin="${TEST_DATABASE_URL:-postgresql://postgres@127.0.0.1:5432/postgres}"
db="rowe_sql_test_$$"
psql "$admin" -q -v ON_ERROR_STOP=1 -c "create database $db"
trap 'psql "$admin" -q -c "drop database if exists $db" >/dev/null' EXIT
args=(-c "\\connect $db" -f "$root/supabase/tests/supabase-stub.sql")
for file in "$root"/supabase/migrations/*.sql; do
  args+=(-f "$file")
done
args+=(-f "$root/supabase/tests/rowe.sql")
psql "$admin" -q -v ON_ERROR_STOP=1 "${args[@]}"
