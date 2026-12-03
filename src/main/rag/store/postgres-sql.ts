import authSql from './postgres-auth.sql?raw'
import roweSql from '../../../../supabase/migrations/20261203120000_rowe_schema.sql?raw'
import type { PostgresSetup } from './postgres'

/** Bundled at build time so a packaged app can set up an empty database. */
export const postgresSetup: PostgresSetup = { authSql, roweSql }
