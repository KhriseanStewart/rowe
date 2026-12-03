/**
 * Public Yellow Pages, shared by every signed-in Rowe user. The rows live in
 * the rowe schema with no owner (owner_id is null), and RLS lets everyone read
 * them. Only the service role can write them, so seeding and imports happen in
 * scripts/seed-yellow-pages.mjs and scripts/import-yellow-pages.mjs, never in
 * the app.
 */
import { ragStore } from './db'
import { getActiveUserId } from '../users'

export const PUBLIC_DIRECTORY_NAME = 'Yellow Pages'
export const PUBLIC_PROJECT_REF = 'yellow-pages:public'

export type YellowPagesEntryInput = {
  title: string
  category?: string
  phone?: string
  email?: string
  website?: string
  address?: string
  city?: string
  region?: string
  country?: string
  tags?: string[]
  body?: string
}

export type YellowPagesDirectory = {
  id: string
  name: string
  status: 'pending' | 'indexing' | 'ready' | 'failed'
  entryCount: number
  ragProjectId?: string
  error?: string
  public: boolean
}

export type YellowPagesStatus = {
  ready: boolean
  entryCount: number
  directory?: YellowPagesDirectory
  projectId?: string
}

export async function listYellowPagesDirectories(): Promise<YellowPagesDirectory[]> {
  if (!getActiveUserId()) return []
  const rows = await (await ragStore()).publicDirectories()
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    status: row.status,
    entryCount: row.entry_count,
    ragProjectId: row.rag_project_id || undefined,
    error: row.error || undefined,
    public: true
  }))
}

export async function getYellowPagesStatus(): Promise<YellowPagesStatus> {
  const dirs = await listYellowPagesDirectories()
  const directory = dirs[0]
  return {
    ready: Boolean(directory && directory.status === 'ready' && directory.entryCount > 0),
    entryCount: directory?.entryCount ?? 0,
    directory,
    projectId: directory?.ragProjectId
  }
}

/** Always include the public Yellow Pages RAG project in asks/searches. */
export async function getPublicYellowPagesProjectIds(): Promise<string[]> {
  if (!getActiveUserId()) return []
  return (await ragStore()).publicYellowPagesProjectIds()
}
