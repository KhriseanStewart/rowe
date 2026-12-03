import { rmSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { inspectGithubRepo } from '../github'
import { inspectLocalFolder, rememberFolderBookmark, withFolderAccess } from '../local-folder'
import { requireActiveUserId } from '../users'
import { ragStore } from './db'
import type { ProjectRow, ProjectUpdate } from './store/types'
import { ragEvents } from './events'
import { checkoutGithubRepo } from './github-source'
import { indexDirectory } from './ingest'

export type StoredProject = {
  id: string
  name: string
  source: 'github' | 'local' | 'yellow_pages'
  location: string
  status: 'indexing' | 'ready' | 'failed'
  selected: boolean
  files: number
  chunks?: number
  addedAt: number
  error?: string
}

async function updateProject(id: string, values: ProjectUpdate): Promise<void> {
  await (await ragStore()).updateProject(id, values)
}

async function findOwnProject(sourceRef: string): Promise<ProjectRow | null> {
  return (await ragStore()).findOwnProject(requireActiveUserId(), sourceRef)
}

export async function listProjects(): Promise<StoredProject[]> {
  requireActiveUserId()
  // RLS returns this person's projects plus public ones. Yellow Pages is an
  // internal retrieval source, so it never shows in the library UI.
  const rows = await (await ragStore()).listProjects()
  return rows.map(mapRow)
}

export async function selectedReadyProjects(): Promise<StoredProject[]> {
  const projects = await listProjects()
  return projects.filter((project) => project.selected && project.status === 'ready')
}

export async function addLocalProject(input: {
  path: string
  name?: string
  bookmark?: string
}): Promise<StoredProject> {
  if (input.bookmark) {
    rememberFolderBookmark(input.path, input.bookmark)
  }
  const folder = inspectLocalFolder(input.path)
  const id = await insertProject({
    name: input.name?.trim() || folder.name,
    source: 'local',
    location: folder.path
  })
  return indexProject(id, folder.path)
}

/** Index a local folder if needed; reuse an existing library entry for the same path. */
export async function ensureLocalProject(input: {
  path: string
  name?: string
}): Promise<StoredProject> {
  const folder = inspectLocalFolder(input.path)
  const existing = await findOwnProject(folder.path)
  if (existing) {
    const project = mapRow(existing)
    if (!project.selected) {
      await updateProject(project.id, { selected: true })
      project.selected = true
    }
    if (project.status === 'ready') return project
    return indexProject(project.id, folder.path)
  }
  return addLocalProject({
    path: folder.path,
    name: input.name?.trim() || folder.name
  })
}

export async function addGithubProject(input: {
  repo: string
  name?: string
}): Promise<StoredProject> {
  const repo = await inspectGithubRepo(input.repo)
  const existing = await findOwnProject(repo.fullName)
  if (existing) {
    const project = mapRow(existing)
    if (!project.selected) {
      await updateProject(project.id, { selected: true })
      project.selected = true
    }
    if (project.status === 'ready') {
      return project
    }
    try {
      const root = await checkoutGithubRepo(repo)
      const indexed = await indexProject(project.id, root)
      await updateProject(project.id, {
        ...(repo.defaultBranch ? { branch: repo.defaultBranch } : {}),
        commit_sha: repo.commitSha || null
      })
      return getProject(project.id).catch(() => indexed)
    } catch (caught) {
      return failProject(project.id, caught)
    }
  }

  const id = await insertProject({
    name: input.name?.trim() || repo.name,
    source: 'github',
    location: repo.fullName
  })
  try {
    const root = await checkoutGithubRepo(repo)
    const project = await indexProject(id, root)
    await updateProject(id, {
      ...(repo.defaultBranch ? { branch: repo.defaultBranch } : {}),
      commit_sha: repo.commitSha || null
    })
    return getProject(id).catch(() => project)
  } catch (caught) {
    return failProject(id, caught)
  }
}

export async function removeProject(id: string): Promise<StoredProject[]> {
  const project = await getProject(id).catch(() => null)
  if (project?.source === 'yellow_pages') {
    throw new Error('That project cannot be removed.')
  }
  await (await ragStore()).deleteOwnProject(requireActiveUserId(), id)
  if (project?.source === 'github') {
    const dest = join(
      app.getPath('userData'),
      'rag',
      'github',
      project.location.replaceAll('/', '__')
    )
    rmSync(dest, { recursive: true, force: true })
  }
  return listProjects()
}

export async function refreshProject(id: string): Promise<StoredProject> {
  const project = await getProject(id)
  if (project.source === 'local') {
    inspectLocalFolder(project.location)
    return indexProject(id, project.location)
  }
  try {
    const repo = await inspectGithubRepo(project.location)
    const root = await checkoutGithubRepo(repo)
    return indexProject(id, root)
  } catch (caught) {
    return failProject(id, caught)
  }
}

export async function setProjectSelected(id: string, selected: boolean): Promise<StoredProject[]> {
  await updateProject(id, { selected })
  return listProjects()
}

async function insertProject(input: {
  name: string
  source: 'github' | 'local' | 'yellow_pages'
  location: string
}): Promise<string> {
  if (await findOwnProject(input.location)) {
    throw new Error(
      input.source === 'github'
        ? 'That GitHub project is already in your library.'
        : 'That folder is already in your library.'
    )
  }
  const id = await (
    await ragStore()
  ).insertProject({
    ownerId: requireActiveUserId(),
    name: input.name,
    source: input.source,
    location: input.location
  })
  ragEvents.progress({
    projectId: id,
    status: 'indexing',
    filesSeen: 0,
    filesTotal: 0,
    chunksWritten: 0
  })
  return id
}

async function indexProject(id: string, root: string): Promise<StoredProject> {
  await updateProject(id, { status: 'indexing', error: null })
  ragEvents.progress({
    projectId: id,
    status: 'indexing',
    filesSeen: 0,
    filesTotal: 0,
    chunksWritten: 0
  })
  try {
    const result = await withFolderAccess(root, () => indexDirectory(id, root))
    await updateProject(id, {
      status: 'ready',
      files: result.files,
      chunks: result.chunks,
      error: null
    })
    ragEvents.progress({
      projectId: id,
      status: 'ready',
      filesSeen: result.files,
      filesTotal: result.files,
      chunksWritten: result.chunks
    })
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : 'Indexing failed'
    await updateProject(id, { status: 'failed', error: message })
    ragEvents.progress({
      projectId: id,
      status: 'failed',
      filesSeen: 0,
      filesTotal: 0,
      chunksWritten: 0,
      error: message
    })
  }
  return getProject(id)
}

async function failProject(id: string, caught: unknown): Promise<StoredProject> {
  const message = caught instanceof Error ? caught.message : 'Project setup failed'
  await updateProject(id, { status: 'failed', error: message })
  ragEvents.progress({
    projectId: id,
    status: 'failed',
    filesSeen: 0,
    filesTotal: 0,
    chunksWritten: 0,
    error: message
  })
  return getProject(id)
}

async function getProject(id: string): Promise<StoredProject> {
  const row = await (await ragStore()).getProject(id)
  if (!row) {
    throw new Error('Project was not found.')
  }
  return mapRow(row)
}

function mapRow(row: ProjectRow): StoredProject {
  return {
    id: row.id,
    name: row.name,
    source: row.source_type,
    location: row.source_ref,
    status: row.status === 'indexing' ? 'indexing' : row.status === 'failed' ? 'failed' : 'ready',
    selected: row.selected,
    files: row.files,
    chunks: row.chunks,
    addedAt: new Date(row.created_at).getTime(),
    error: row.error || undefined
  }
}
