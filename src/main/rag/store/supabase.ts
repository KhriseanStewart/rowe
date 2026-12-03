import { db, must, selectAll } from '../../supabase/client'
import type { ProjectRow, RagStore, SearchHit } from './types'

const PROJECT_COLUMNS =
  'id, name, source_type, source_ref, selected, status, files, chunks, created_at, error'

const vectorLiteral = (values: number[]): string => `[${values.join(',')}]`

async function rpcHits(name: string, args: Record<string, unknown>): Promise<SearchHit[]> {
  return must<SearchHit[]>(await db().rpc(name, args)) ?? []
}

/**
 * The hosted default: Rowe's tables in the rowe schema of the shared Supabase
 * project, reached with the signed-in person's session. RLS scopes every row.
 */
export function supabaseStore(): RagStore {
  return {
    kind: 'supabase',

    async getProject(id) {
      return must<ProjectRow | null>(
        await db().from('rag_projects').select(PROJECT_COLUMNS).eq('id', id).maybeSingle()
      )
    },
    async findOwnProject(ownerId, sourceRef) {
      return must<ProjectRow | null>(
        await db()
          .from('rag_projects')
          .select(PROJECT_COLUMNS)
          .eq('owner_id', ownerId)
          .eq('source_ref', sourceRef)
          .maybeSingle()
      )
    },
    async listProjects() {
      return must<ProjectRow[]>(
        await db()
          .from('rag_projects')
          .select(PROJECT_COLUMNS)
          .neq('source_type', 'yellow_pages')
          .order('created_at', { ascending: false })
      )
    },
    async insertProject(input) {
      const row = must<{ id: string }>(
        await db()
          .from('rag_projects')
          .insert({
            name: input.name,
            source_type: input.source,
            source_ref: input.location,
            selected: true,
            status: 'indexing'
          })
          .select('id')
          .single()
      )
      return row.id
    },
    async updateProject(id, values) {
      must(
        await db()
          .from('rag_projects')
          .update({ ...values, updated_at: new Date().toISOString() })
          .eq('id', id)
      )
    },
    async deleteOwnProject(ownerId, id) {
      must(await db().from('rag_projects').delete().eq('id', id).eq('owner_id', ownerId))
    },
    async projectNames(ids) {
      const rows = must<Array<{ name: string }>>(
        await db().from('rag_projects').select('name').in('id', ids)
      )
      return (rows ?? []).map((row) => row.name)
    },

    async startIndexRun(projectId, embeddingModel, filesSeen) {
      const run = must<{ id: string }>(
        await db()
          .from('rag_index_runs')
          .insert({ project_id: projectId, embedding_model: embeddingModel, files_seen: filesSeen })
          .select('id')
          .single()
      )
      return run.id
    },
    async finishIndexRun(id, filesSeen, chunksWritten) {
      must(
        await db()
          .from('rag_index_runs')
          .update({
            files_seen: filesSeen,
            chunks_written: chunksWritten,
            finished_at: new Date().toISOString()
          })
          .eq('id', id)
      )
    },
    async listDocuments(projectId) {
      return selectAll<{ id: string; path: string; content_hash: string }>((from, to) =>
        db()
          .from('rag_documents')
          .select('id, path, content_hash')
          .eq('project_id', projectId)
          .order('id')
          .range(from, to)
      )
    },
    async documentChunkCounts(projectId) {
      return selectAll<{ document_id: string; chunks: number }>((from, to) =>
        db().rpc('document_chunk_counts', { p_project_id: projectId }).range(from, to)
      )
    },
    async insertDocument(row) {
      must(await db().from('rag_documents').insert(row))
    },
    async deleteDocuments(ids) {
      for (let i = 0; i < ids.length; i += 200) {
        must(
          await db()
            .from('rag_documents')
            .delete()
            .in('id', ids.slice(i, i + 200))
        )
      }
    },
    async insertChunks(rows) {
      if (rows.length) must(await db().from('rag_chunks').insert(rows))
    },
    async setChunkEmbeddings(ids, vectors) {
      if (!ids.length) return
      must(
        await db().rpc('set_chunk_embeddings', {
          p_ids: ids,
          p_embeddings: vectors.map(vectorLiteral)
        })
      )
    },

    searchKeyword(input) {
      return rpcHits('search_keyword', {
        p_tsquery: input.tsquery,
        p_project_ids: input.projectIds,
        p_limit: input.limit,
        p_like: input.like,
        p_path_like: input.pathLike,
        p_symbols: input.symbols,
        p_line_start: input.lineStart,
        p_line_end: input.lineEnd
      })
    },
    searchVector(embedding, projectIds, limit) {
      return rpcHits('search_vector', {
        p_embedding: vectorLiteral(embedding),
        p_project_ids: projectIds,
        p_limit: limit
      })
    },
    searchPaths(input) {
      return rpcHits('search_paths', {
        p_project_ids: input.projectIds,
        p_paths: input.paths,
        p_names: input.names,
        p_limit: input.limit,
        p_line_start: input.lineStart,
        p_line_end: input.lineEnd
      })
    },
    chunkNeighbors(input) {
      return rpcHits('chunk_neighbors', {
        p_project_ids: input.projectIds,
        p_document_ids: input.documentIds,
        p_from: input.from,
        p_to: input.to
      })
    },
    projectIntros(projectIds) {
      return rpcHits('project_intros', { p_project_ids: projectIds })
    },
    async projectFiles(projectIds) {
      return selectAll((from, to) =>
        db().rpc('project_files', { p_project_ids: projectIds }).range(from, to)
      )
    },
    async projectManifests(projectIds) {
      return must(await db().rpc('project_manifests', { p_project_ids: projectIds })) ?? []
    },

    async publicDirectories() {
      return must(
        await db()
          .from('yellow_pages_directories')
          .select('id, name, status, entry_count, rag_project_id, error')
          .is('owner_id', null)
          .order('updated_at', { ascending: false })
      )
    },
    async publicYellowPagesProjectIds() {
      const rows = must<Array<{ id: string }>>(
        await db()
          .from('rag_projects')
          .select('id')
          .is('owner_id', null)
          .eq('source_type', 'yellow_pages')
          .eq('status', 'ready')
      )
      return rows.map((row) => row.id)
    }
  }
}
