import pg from 'pg'
import type { ProjectRow, RagStore, SearchHit } from './types'

/**
 * Self-hosted Postgres (with pgvector). Rowe runs the same rowe schema and SQL
 * functions as on Supabase. On first connect it creates them: a small auth
 * shim (roles, auth.users, auth.uid()) when the database is not Supabase, then
 * the migration. Every query runs as the authenticated role with the local
 * person's id as the JWT subject, so the same row-level security applies.
 */

const PROJECT_COLUMNS =
  "id, name, source_type, source_ref, selected, status, files, chunks, to_json(created_at) #>> '{}' as created_at, error"
const HIT = 'select * from rowe.'
const vectorLiteral = (values: number[]): string => `[${values.join(',')}]`

type Query = <T = Record<string, unknown>>(text: string, values?: unknown[]) => Promise<T[]>

/** SQL run on first connect: the auth shim for plain Postgres, then the rowe migration. */
export type PostgresSetup = { authSql: string; roweSql: string }

export function postgresStore(
  connectionString: string,
  userId: () => string,
  setup: PostgresSetup
): RagStore {
  const { authSql, roweSql } = setup
  const pool = new pg.Pool({ connectionString, max: 4 })
  let ready: Promise<void> | undefined
  let localAuth = false
  const knownUsers = new Set<string>()

  async function bootstrap(): Promise<void> {
    const client = await pool.connect()
    try {
      const { rows } = await client.query<{ auth: boolean; rowe: boolean; local: boolean }>(
        `select exists (select 1 from pg_namespace where nspname = 'auth') as auth,
                exists (select 1 from pg_namespace where nspname = 'rowe') as rowe,
                coalesce((select obj_description(oid, 'pg_namespace') from pg_namespace
                           where nspname = 'auth') = 'rowe-local', false) as local`
      )
      const state = rows[0]
      await client.query('begin')
      if (!state.auth) {
        await client.query(authSql)
        localAuth = true
      } else {
        localAuth = state.local
      }
      if (!state.rowe) await client.query(roweSql)
      // Lets this login switch to the authenticated role so RLS applies to it.
      await client.query(`do $$ begin
        if not pg_has_role(current_user, 'authenticated', 'member') then
          execute format('grant authenticated to %I', current_user);
        end if;
      end $$`)
      await client.query('commit')
    } catch (error) {
      await client.query('rollback').catch(() => undefined)
      throw new Error(
        `Could not set up the Rowe tables in Postgres: ${error instanceof Error ? error.message : error}. ` +
          'The database needs the pgvector extension, and the login needs rights to create schemas.'
      )
    } finally {
      client.release()
    }
  }

  async function run<T>(work: (query: Query) => Promise<T>): Promise<T> {
    ready ??= bootstrap().catch((error) => {
      ready = undefined
      throw error
    })
    await ready
    const uid = userId()
    const client = await pool.connect()
    try {
      await client.query('begin')
      if (localAuth && !knownUsers.has(uid)) {
        await client.query('insert into auth.users (id) values ($1) on conflict do nothing', [uid])
        knownUsers.add(uid)
      }
      await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid])
      await client.query('set local role authenticated')
      const result = await work(async (text, values) => (await client.query(text, values)).rows)
      await client.query('commit')
      return result
    } catch (error) {
      await client.query('rollback').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  }

  const hits = (text: string, values: unknown[]): Promise<SearchHit[]> =>
    run((query) => query<SearchHit>(text, values))

  return {
    kind: 'postgres',
    close: () => pool.end(),

    async getProject(id) {
      const rows = await run((q) =>
        q<ProjectRow>(`select ${PROJECT_COLUMNS} from rowe.rag_projects where id = $1`, [id])
      )
      return rows[0] ?? null
    },
    async findOwnProject(ownerId, sourceRef) {
      const rows = await run((q) =>
        q<ProjectRow>(
          `select ${PROJECT_COLUMNS} from rowe.rag_projects where owner_id = $1 and source_ref = $2`,
          [ownerId, sourceRef]
        )
      )
      return rows[0] ?? null
    },
    listProjects() {
      return run((q) =>
        q<ProjectRow>(
          `select ${PROJECT_COLUMNS} from rowe.rag_projects
            where source_type <> 'yellow_pages' order by created_at desc`
        )
      )
    },
    async insertProject(input) {
      const rows = await run((q) =>
        q<{ id: string }>(
          `insert into rowe.rag_projects (name, source_type, source_ref, selected, status)
           values ($1, $2, $3, true, 'indexing') returning id`,
          [input.name, input.source, input.location]
        )
      )
      return rows[0].id
    },
    async updateProject(id, values) {
      const keys = Object.keys(values).filter((key) => /^[a-z_]+$/.test(key))
      const sets = keys.map((key, index) => `${key} = $${index + 2}`)
      await run((q) =>
        q(
          `update rowe.rag_projects set ${[...sets, 'updated_at = now()'].join(', ')} where id = $1`,
          [id, ...keys.map((key) => values[key as keyof typeof values])]
        )
      )
    },
    async deleteOwnProject(ownerId, id) {
      await run((q) =>
        q('delete from rowe.rag_projects where id = $1 and owner_id = $2', [id, ownerId])
      )
    },
    async projectNames(ids) {
      const rows = await run((q) =>
        q<{ name: string }>('select name from rowe.rag_projects where id = any ($1::uuid[])', [ids])
      )
      return rows.map((row) => row.name)
    },

    async startIndexRun(projectId, embeddingModel, filesSeen) {
      const rows = await run((q) =>
        q<{ id: string }>(
          `insert into rowe.rag_index_runs (project_id, embedding_model, files_seen)
           values ($1, $2, $3) returning id`,
          [projectId, embeddingModel, filesSeen]
        )
      )
      return rows[0].id
    },
    async finishIndexRun(id, filesSeen, chunksWritten) {
      await run((q) =>
        q(
          `update rowe.rag_index_runs set files_seen = $2, chunks_written = $3, finished_at = now()
            where id = $1`,
          [id, filesSeen, chunksWritten]
        )
      )
    },
    listDocuments(projectId) {
      return run((q) =>
        q<{ id: string; path: string; content_hash: string }>(
          'select id, path, content_hash from rowe.rag_documents where project_id = $1',
          [projectId]
        )
      )
    },
    documentChunkCounts(projectId) {
      return run((q) =>
        q<{ document_id: string; chunks: number }>('select * from rowe.document_chunk_counts($1)', [
          projectId
        ])
      )
    },
    async insertDocument(row) {
      await run((q) =>
        q(
          `insert into rowe.rag_documents (id, project_id, path, language, content_hash, byte_size, updated_at)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [
            row.id,
            row.project_id,
            row.path,
            row.language,
            row.content_hash,
            row.byte_size,
            row.updated_at
          ]
        )
      )
    },
    async deleteDocuments(ids) {
      if (!ids.length) return
      await run((q) => q('delete from rowe.rag_documents where id = any ($1::uuid[])', [ids]))
    },
    async insertChunks(rows) {
      if (!rows.length) return
      await run((q) =>
        q(
          `insert into rowe.rag_chunks
             (id, document_id, project_id, chunk_index, start_line, end_line, symbol, content)
           select * from unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::int[], $5::int[], $6::int[],
                                $7::text[], $8::text[])`,
          [
            rows.map((r) => r.id),
            rows.map((r) => r.document_id),
            rows.map((r) => r.project_id),
            rows.map((r) => r.chunk_index),
            rows.map((r) => r.start_line),
            rows.map((r) => r.end_line),
            rows.map((r) => r.symbol),
            rows.map((r) => r.content)
          ]
        )
      )
    },
    async setChunkEmbeddings(ids, vectors) {
      if (!ids.length) return
      await run((q) =>
        q('select rowe.set_chunk_embeddings($1::uuid[], $2::text[])', [
          ids,
          vectors.map(vectorLiteral)
        ])
      )
    },

    searchKeyword(input) {
      return hits(`${HIT}search_keyword($1, $2::uuid[], $3, $4, $5, $6, $7, $8)`, [
        input.tsquery,
        input.projectIds,
        input.limit,
        input.like,
        input.pathLike,
        input.symbols,
        input.lineStart,
        input.lineEnd
      ])
    },
    searchVector(embedding, projectIds, limit) {
      return hits(`${HIT}search_vector($1, $2::uuid[], $3)`, [
        vectorLiteral(embedding),
        projectIds,
        limit
      ])
    },
    searchPaths(input) {
      return hits(`${HIT}search_paths($1::uuid[], $2, $3, $4, $5, $6)`, [
        input.projectIds,
        input.paths,
        input.names,
        input.limit,
        input.lineStart,
        input.lineEnd
      ])
    },
    chunkNeighbors(input) {
      return hits(`${HIT}chunk_neighbors($1::uuid[], $2::uuid[], $3::int[], $4::int[])`, [
        input.projectIds,
        input.documentIds,
        input.from,
        input.to
      ])
    },
    projectIntros(projectIds) {
      return hits(`${HIT}project_intros($1::uuid[])`, [projectIds])
    },
    projectFiles(projectIds) {
      return run((q) => q(`${HIT}project_files($1::uuid[])`, [projectIds]))
    },
    projectManifests(projectIds) {
      return run((q) => q(`${HIT}project_manifests($1::uuid[])`, [projectIds]))
    },

    publicDirectories() {
      return run((q) =>
        q(
          `select id, name, status, entry_count, rag_project_id, error
             from rowe.yellow_pages_directories where owner_id is null order by updated_at desc`
        )
      )
    },
    async publicYellowPagesProjectIds() {
      const rows = await run((q) =>
        q<{ id: string }>(
          `select id from rowe.rag_projects
            where owner_id is null and source_type = 'yellow_pages' and status = 'ready'`
        )
      )
      return rows.map((row) => row.id)
    }
  }
}
