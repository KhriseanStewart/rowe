import { databaseKind, postgresUrl, sqlitePath } from '../../database'
import { requireActiveUserId } from '../../users'
import type { RagStore } from './types'

let cached: { key: string; store: RagStore } | undefined

export async function ragStore(): Promise<RagStore> {
  const kind = databaseKind()
  const key = `${kind}:${kind === 'postgres' ? postgresUrl() : kind === 'sqlite' ? sqlitePath() : ''}`
  if (cached?.key === key) return cached.store
  let store: RagStore
  if (kind === 'postgres') {
    const url = postgresUrl()
    if (!url) throw new Error('ROWE_DATABASE is postgres, so set ROWE_DATABASE_URL in .env.')
    const [{ postgresStore }, { postgresSetup }] = await Promise.all([
      import('./postgres'),
      import('./postgres-sql')
    ])
    store = postgresStore(url, requireActiveUserId, postgresSetup)
  } else if (kind === 'sqlite') {
    const { sqliteStore } = await import('./sqlite')
    store = sqliteStore(sqlitePath(), requireActiveUserId)
  } else {
    const { supabaseStore } = await import('./supabase')
    store = supabaseStore()
  }
  cached = { key, store }
  return store
}
