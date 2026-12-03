/**
 * Everything the RAG library needs from a database. Rowe ships three
 * implementations (Supabase, Postgres, SQLite) and picks one at startup from
 * ROWE_DATABASE, so indexed projects live in whichever database is set up.
 */

export type ProjectSource = 'github' | 'local' | 'yellow_pages'
export type ProjectStatus = 'pending' | 'indexing' | 'ready' | 'failed'

export type ProjectRow = {
  id: string
  name: string
  source_type: ProjectSource
  source_ref: string
  selected: boolean
  status: string
  files: number
  chunks: number
  created_at: string
  error: string | null
}

export type ProjectUpdate = Partial<{
  status: ProjectStatus
  selected: boolean
  files: number
  chunks: number
  error: string | null
  name: string
  source_ref: string
  branch: string | null
  commit_sha: string | null
}>

export type DocumentRow = {
  id: string
  project_id: string
  path: string
  language: string | null
  content_hash: string
  byte_size: number
  updated_at: string
}

export type ChunkRow = {
  id: string
  document_id: string
  project_id: string
  chunk_index: number
  start_line: number | null
  end_line: number | null
  symbol: string | null
  content: string
}

/** One search result; the same shape as the rowe.search_hit Postgres type. */
export type SearchHit = {
  id: string
  document_id: string
  chunk_index: number
  project_id: string
  project_name: string
  path: string
  language: string | null
  symbol: string | null
  start_line: number | null
  end_line: number | null
  content: string
  score: number
}

export type KeywordSearch = {
  /** Postgres to_tsquery text: terms joined with " | ". */
  tsquery: string
  /** Plain search terms, for backends without to_tsquery. */
  terms: string[]
  projectIds: string[]
  limit: number
  like: string[]
  pathLike: string[]
  symbols: string[]
  lineStart: number | null
  lineEnd: number | null
}

export type PathSearch = {
  projectIds: string[]
  paths: string[]
  names: string[]
  limit: number
  lineStart: number | null
  lineEnd: number | null
}

export type NeighborSearch = {
  projectIds: string[]
  documentIds: string[]
  from: number[]
  to: number[]
}

export type ProjectFileRow = {
  project_id: string
  project_name: string
  source_type: string
  files: number
  path: string | null
}

export type ManifestRow = { project_name: string; path: string; content: string }

export type PublicDirectoryRow = {
  id: string
  name: string
  status: ProjectStatus
  entry_count: number
  rag_project_id: string | null
  error: string | null
}

export interface RagStore {
  readonly kind: 'supabase' | 'postgres' | 'sqlite'

  // Projects. Reads see the person's own projects plus public ones.
  getProject(id: string): Promise<ProjectRow | null>
  findOwnProject(ownerId: string, sourceRef: string): Promise<ProjectRow | null>
  listProjects(): Promise<ProjectRow[]>
  insertProject(input: {
    ownerId: string
    name: string
    source: ProjectSource
    location: string
  }): Promise<string>
  updateProject(id: string, values: ProjectUpdate): Promise<void>
  deleteOwnProject(ownerId: string, id: string): Promise<void>
  projectNames(ids: string[]): Promise<string[]>

  // Indexing.
  startIndexRun(projectId: string, embeddingModel: string, filesSeen: number): Promise<string>
  finishIndexRun(id: string, filesSeen: number, chunksWritten: number): Promise<void>
  listDocuments(
    projectId: string
  ): Promise<Array<{ id: string; path: string; content_hash: string }>>
  documentChunkCounts(projectId: string): Promise<Array<{ document_id: string; chunks: number }>>
  insertDocument(row: DocumentRow): Promise<void>
  deleteDocuments(ids: string[]): Promise<void>
  insertChunks(rows: ChunkRow[]): Promise<void>
  setChunkEmbeddings(ids: string[], vectors: number[][]): Promise<void>

  // Retrieval.
  searchKeyword(input: KeywordSearch): Promise<SearchHit[]>
  searchVector(embedding: number[], projectIds: string[], limit: number): Promise<SearchHit[]>
  searchPaths(input: PathSearch): Promise<SearchHit[]>
  chunkNeighbors(input: NeighborSearch): Promise<SearchHit[]>
  projectIntros(projectIds: string[]): Promise<SearchHit[]>
  projectFiles(projectIds: string[]): Promise<ProjectFileRow[]>
  projectManifests(projectIds: string[]): Promise<ManifestRow[]>

  // Public Yellow Pages (read-only in the app).
  publicDirectories(): Promise<PublicDirectoryRow[]>
  publicYellowPagesProjectIds(): Promise<string[]>

  /** Releases connections (tests and shutdown). */
  close?(): Promise<void>
}

/** Paths the search functions skip: lockfiles add noise, not answers. */
export const LOCKFILE_RE = /(^|\/)(package-lock\.json|.+\.lock)$/i
export const MANIFEST_RE =
  /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|requirements\.txt|pyproject\.toml|Cargo\.toml|go\.mod|composer\.json|Gemfile|Podfile|pubspec\.yaml)$/i
export const README_RE = /(^|\/)readme(\.(md|txt|rst))?$/i
export const PACKAGE_JSON_RE = /(^|\/)package\.json$/i
