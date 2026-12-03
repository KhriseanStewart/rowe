/**
 * Rowe's library lives in whichever database is set up (see store/index.ts):
 * the hosted Supabase project, a self-hosted Postgres with pgvector, or a local
 * SQLite file. Every backend stores embeddings, so vector search always works
 * once an embeddings provider is configured.
 */
export { ragStore } from './store'
export { databaseKind, localAccounts } from '../database'
export type { RagStore } from './store/types'

export function vectorEnabled(): boolean {
  return true
}
