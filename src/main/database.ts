import { join } from 'path'
import { app } from 'electron'
import { supabaseReady } from './supabase/client'

export type DatabaseKind = 'supabase' | 'postgres' | 'sqlite'

const ALIASES: Record<string, DatabaseKind> = {
  supabase: 'supabase',
  postgres: 'postgres',
  postgresql: 'postgres',
  pg: 'postgres',
  sqlite: 'sqlite',
  sqlite3: 'sqlite',
  sql: 'sqlite',
  local: 'sqlite'
}

function env(name: string): string | undefined {
  return process.env[name]?.trim() || undefined
}

export function postgresUrl(): string | undefined {
  return env('ROWE_DATABASE_URL') || env('DATABASE_URL')
}

/**
 * Where Rowe keeps its library: ROWE_DATABASE=supabase|postgres|sqlite. When it
 * is not set, Rowe uses Supabase if it is configured, then Postgres if a
 * connection string is set, and otherwise a local SQLite file.
 */
export function databaseKind(): DatabaseKind {
  const raw = (env('ROWE_DATABASE') || '').toLowerCase()
  const chosen = ALIASES[raw]
  if (chosen) return chosen
  if (supabaseReady()) return 'supabase'
  if (postgresUrl()) return 'postgres'
  return 'sqlite'
}

/** Self-hosted modes have one local person and no sign-in. */
export function localAccounts(): boolean {
  return databaseKind() !== 'supabase'
}

export function sqlitePath(): string {
  return env('ROWE_SQLITE_PATH') || join(app.getPath('userData'), 'rowe.sqlite')
}
