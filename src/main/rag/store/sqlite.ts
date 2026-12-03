import { mkdirSync } from 'fs'
import { dirname } from 'path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
  LOCKFILE_RE,
  MANIFEST_RE,
  PACKAGE_JSON_RE,
  README_RE,
  type ProjectRow,
  type RagStore,
  type SearchHit
} from './types'

/**
 * A local SQLite file (node:sqlite, built into Electron). Keyword search uses
 * FTS5; vector search compares embeddings in memory, which is fine for a
 * personal library. Nothing leaves the machine except calls to the AI provider.
 */

const SCHEMA = `
pragma journal_mode = wal;
pragma foreign_keys = on;
create table if not exists rag_projects (
  id text primary key,
  owner_id text,
  name text not null,
  source_type text not null check (source_type in ('github', 'local', 'yellow_pages')),
  source_ref text not null,
  branch text,
  commit_sha text,
  selected integer not null default 1,
  status text not null default 'pending'
    check (status in ('pending', 'indexing', 'ready', 'failed')),
  files integer not null default 0,
  chunks integer not null default 0,
  error text,
  metadata text not null default '{}',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  unique (owner_id, source_ref)
);
create table if not exists rag_documents (
  id text primary key,
  project_id text not null references rag_projects (id) on delete cascade,
  path text not null,
  language text,
  content_hash text not null,
  byte_size integer not null,
  updated_at text,
  unique (project_id, path)
);
create table if not exists rag_chunks (
  id text primary key,
  document_id text not null references rag_documents (id) on delete cascade,
  project_id text not null references rag_projects (id) on delete cascade,
  chunk_index integer not null,
  start_line integer,
  end_line integer,
  symbol text,
  content text not null,
  embedding blob,
  unique (document_id, chunk_index)
);
create index if not exists rag_chunks_project_idx on rag_chunks (project_id);
create virtual table if not exists rag_chunks_fts using fts5(
  content, content = 'rag_chunks', content_rowid = 'rowid', tokenize = 'unicode61'
);
create trigger if not exists rag_chunks_ai after insert on rag_chunks begin
  insert into rag_chunks_fts (rowid, content) values (new.rowid, new.content);
end;
create trigger if not exists rag_chunks_ad after delete on rag_chunks begin
  insert into rag_chunks_fts (rag_chunks_fts, rowid, content) values ('delete', old.rowid, old.content);
end;
create table if not exists rag_index_runs (
  id text primary key,
  project_id text not null references rag_projects (id) on delete cascade,
  embedding_model text not null default 'none',
  files_seen integer not null default 0,
  chunks_written integer not null default 0,
  started_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at text,
  error text
);
`

const PROJECT_COLUMNS =
  'id, name, source_type, source_ref, selected, status, files, chunks, created_at, error'
const HIT_COLUMNS = `c.rowid as rid, c.id, c.document_id, c.chunk_index, c.project_id,
  p.name as project_name, d.path, d.language, c.symbol, c.start_line, c.end_line, c.content`
const HIT_FROM = `from rag_chunks c
  join rag_documents d on d.id = c.document_id
  join rag_projects p on p.id = c.project_id`

type Row = Record<string, SQLInputValue>
type HitRow = Omit<SearchHit, 'score'> & { rid: number }

const marks = (count: number): string => Array(Math.max(count, 1)).fill('?').join(', ')
const clampLimit = (limit: number): number => Math.min(Math.max(limit, 1), 100)

/** Postgres ILIKE pattern to a case-insensitive RegExp. */
function likeToRegExp(pattern: string): RegExp {
  const body = pattern
    .split('')
    .map((ch) =>
      ch === '%' ? '.*' : ch === '_' ? '.' : ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
    )
    .join('')
  return new RegExp(`^${body}$`, 'is')
}

const anyLike = (value: string | null, patterns: RegExp[]): boolean =>
  value != null && patterns.some((re) => re.test(value))

function toBlob(vector: number[]): Uint8Array {
  return new Uint8Array(new Float32Array(vector).buffer)
}

function fromBlob(blob: Uint8Array): Float32Array {
  return new Float32Array(blob.slice().buffer)
}

function cosine(a: number[], b: Float32Array): number {
  let dot = 0
  let na = 0
  let nb = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i += 1) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

/** FTS5 query matching any of the terms, each quoted so punctuation is literal. */
export function ftsQuery(terms: string[]): string {
  return terms
    .map((term) => term.replace(/"/g, '').trim())
    .filter(Boolean)
    .map((term) => `"${term}"`)
    .join(' OR ')
}

export function sqliteStore(path: string, userId: () => string): RagStore {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(SCHEMA)

  const all = <T>(sql: string, ...params: SQLInputValue[]): T[] =>
    db.prepare(sql).all(...params) as unknown as T[]
  const one = <T>(sql: string, ...params: SQLInputValue[]): T | null =>
    (db.prepare(sql).get(...params) as unknown as T | undefined) ?? null
  const exec = (sql: string, ...params: SQLInputValue[]): void => {
    db.prepare(sql).run(...params)
  }
  function transaction(work: () => void): void {
    db.exec('begin')
    try {
      work()
      db.exec('commit')
    } catch (error) {
      db.exec('rollback')
      throw error
    }
  }

  // The person's own projects and public ones, like the RLS policy on Postgres.
  const visible = (): { sql: string; params: SQLInputValue[] } => ({
    sql: '(p.owner_id is null or p.owner_id = ?)',
    params: [userId()]
  })

  const project = (row: Row | null): ProjectRow | null =>
    row ? ({ ...row, selected: Boolean(row.selected) } as unknown as ProjectRow) : null

  function selectedHits(
    projectIds: string[],
    where: string,
    params: SQLInputValue[],
    limit = 5000
  ): HitRow[] {
    const scope = visible()
    return all<HitRow>(
      `select ${HIT_COLUMNS} ${HIT_FROM}
        where p.selected = 1 and ${scope.sql} and c.project_id in (${marks(projectIds.length)})
          and (${where})
        limit ${limit}`,
      ...scope.params,
      ...projectIds,
      ...params
    )
  }

  const strip = ({ rid: _rid, ...hit }: HitRow, score: number): SearchHit => ({ ...hit, score })

  return {
    kind: 'sqlite',
    close: async () => db.close(),

    async getProject(id) {
      const scope = visible()
      return project(
        one<Row>(
          `select ${PROJECT_COLUMNS} from rag_projects p where id = ? and ${scope.sql}`,
          id,
          ...scope.params
        )
      )
    },
    async findOwnProject(ownerId, sourceRef) {
      return project(
        one<Row>(
          `select ${PROJECT_COLUMNS} from rag_projects where owner_id = ? and source_ref = ?`,
          ownerId,
          sourceRef
        )
      )
    },
    async listProjects() {
      const scope = visible()
      return all<Row>(
        `select ${PROJECT_COLUMNS} from rag_projects p
          where source_type <> 'yellow_pages' and ${scope.sql}
          order by created_at desc`,
        ...scope.params
      ).map((row) => project(row)!)
    },
    async insertProject(input) {
      const id = crypto.randomUUID()
      exec(
        `insert into rag_projects (id, owner_id, name, source_type, source_ref, selected, status)
         values (?, ?, ?, ?, ?, 1, 'indexing')`,
        id,
        input.ownerId,
        input.name,
        input.source,
        input.location
      )
      return id
    },
    async updateProject(id, values) {
      const keys = Object.keys(values).filter((key) => /^[a-z_]+$/.test(key))
      const params = keys.map((key) => {
        const value = values[key as keyof typeof values]
        return typeof value === 'boolean' ? (value ? 1 : 0) : (value ?? null)
      })
      const sets = [
        ...keys.map((key) => `${key} = ?`),
        `updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      ]
      exec(
        `update rag_projects set ${sets.join(', ')} where id = ? and owner_id = ?`,
        ...params,
        id,
        userId()
      )
    },
    async deleteOwnProject(ownerId, id) {
      exec('delete from rag_projects where id = ? and owner_id = ?', id, ownerId)
    },
    async projectNames(ids) {
      if (!ids.length) return []
      const scope = visible()
      return all<{ name: string }>(
        `select name from rag_projects p where id in (${marks(ids.length)}) and ${scope.sql}`,
        ...ids,
        ...scope.params
      ).map((row) => row.name)
    },

    async startIndexRun(projectId, embeddingModel, filesSeen) {
      const id = crypto.randomUUID()
      exec(
        'insert into rag_index_runs (id, project_id, embedding_model, files_seen) values (?, ?, ?, ?)',
        id,
        projectId,
        embeddingModel,
        filesSeen
      )
      return id
    },
    async finishIndexRun(id, filesSeen, chunksWritten) {
      exec(
        `update rag_index_runs set files_seen = ?, chunks_written = ?,
           finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?`,
        filesSeen,
        chunksWritten,
        id
      )
    },
    async listDocuments(projectId) {
      return all('select id, path, content_hash from rag_documents where project_id = ?', projectId)
    },
    async documentChunkCounts(projectId) {
      return all(
        `select document_id, count(*) as chunks from rag_chunks where project_id = ?
          group by document_id`,
        projectId
      )
    },
    async insertDocument(row) {
      exec(
        `insert into rag_documents (id, project_id, path, language, content_hash, byte_size, updated_at)
         values (?, ?, ?, ?, ?, ?, ?)`,
        row.id,
        row.project_id,
        row.path,
        row.language,
        row.content_hash,
        row.byte_size,
        row.updated_at
      )
    },
    async deleteDocuments(ids) {
      transaction(() => {
        for (let i = 0; i < ids.length; i += 200) {
          const batch = ids.slice(i, i + 200)
          exec(`delete from rag_documents where id in (${marks(batch.length)})`, ...batch)
        }
      })
    },
    async insertChunks(rows) {
      const insert = db.prepare(
        `insert into rag_chunks
           (id, document_id, project_id, chunk_index, start_line, end_line, symbol, content)
         values (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      transaction(() => {
        for (const r of rows) {
          insert.run(
            r.id,
            r.document_id,
            r.project_id,
            r.chunk_index,
            r.start_line,
            r.end_line,
            r.symbol,
            r.content
          )
        }
      })
    },
    async setChunkEmbeddings(ids, vectors) {
      if (ids.length !== vectors.length) throw new Error('Each chunk needs one embedding.')
      const update = db.prepare('update rag_chunks set embedding = ? where id = ?')
      transaction(() => {
        ids.forEach((id, i) => update.run(toBlob(vectors[i]), id))
      })
    },

    async searchKeyword(input) {
      if (!input.projectIds.length) return []
      const match = ftsQuery(input.terms)
      const ftsRank = new Map<number, number>()
      if (match) {
        for (const row of all<{ rowid: number; rank: number }>(
          `select rowid, bm25(rag_chunks_fts) as rank from rag_chunks_fts
            where rag_chunks_fts match ? order by rank limit 2000`,
          match
        )) {
          ftsRank.set(row.rowid, -row.rank)
        }
      }
      const like = input.like.map(likeToRegExp)
      const pathLike = input.pathLike.map(likeToRegExp)
      const symbols = input.symbols.map(likeToRegExp)
      const orLike = (column: string, patterns: string[]): string =>
        patterns.length ? patterns.map(() => `${column} like ?`).join(' or ') : '0'
      const candidates = selectedHits(
        input.projectIds,
        [
          ftsRank.size ? `c.rowid in (${[...ftsRank.keys()].join(', ')})` : '0',
          orLike('d.path', input.like),
          orLike('d.path', input.pathLike),
          orLike('c.symbol', input.symbols),
          orLike('c.content', input.like)
        ].join(' or '),
        [...input.like, ...input.pathLike, ...input.symbols, ...input.like]
      )
      const { lineStart, lineEnd } = input
      return candidates
        .filter((hit) => !LOCKFILE_RE.test(hit.path))
        .map((hit) => {
          const bm25 = ftsRank.get(hit.rid) ?? 0
          const score =
            (bm25 > 0 ? (bm25 / (1 + bm25)) * 2 : 0) +
            (anyLike(hit.path, like) ? 1.6 : 0) +
            (anyLike(hit.path, pathLike) ? 2.4 : 0) +
            (anyLike(hit.symbol, symbols) ? 2.2 : 0) +
            (anyLike(hit.content, like) ? 0.4 : 0) +
            (lineStart != null &&
            lineEnd != null &&
            hit.start_line != null &&
            hit.end_line != null &&
            hit.start_line <= lineEnd &&
            hit.end_line >= lineStart
              ? 3
              : 0)
          return strip(hit, score)
        })
        .sort(
          (a, b) => b.score - a.score || a.chunk_index - b.chunk_index || (a.id < b.id ? -1 : 1)
        )
        .slice(0, clampLimit(input.limit))
    },
    async searchVector(embedding, projectIds, limit) {
      if (!projectIds.length || !embedding.length) return []
      const scope = visible()
      const scored = all<{ rid: number; path: string; embedding: Uint8Array }>(
        `select c.rowid as rid, d.path, c.embedding ${HIT_FROM}
          where p.selected = 1 and ${scope.sql} and c.project_id in (${marks(projectIds.length)})
            and c.embedding is not null`,
        ...scope.params,
        ...projectIds
      )
        .filter((row) => !LOCKFILE_RE.test(row.path))
        .map((row) => ({ rid: row.rid, score: cosine(embedding, fromBlob(row.embedding)) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, clampLimit(limit))
      if (!scored.length) return []
      const rows = new Map(
        all<HitRow>(
          `select ${HIT_COLUMNS} ${HIT_FROM} where c.rowid in (${scored.map((s) => s.rid).join(', ')})`
        ).map((row) => [row.rid, row])
      )
      return scored.flatMap((s) => {
        const row = rows.get(s.rid)
        return row ? [strip(row, s.score)] : []
      })
    },
    async searchPaths(input) {
      if (!input.projectIds.length) return []
      const patterns = [...input.paths, ...input.names]
      if (!patterns.length) return []
      const { lineStart, lineEnd } = input
      const inRange = (hit: HitRow): boolean =>
        lineStart != null &&
        lineEnd != null &&
        hit.start_line != null &&
        hit.end_line != null &&
        hit.start_line <= lineEnd &&
        hit.end_line >= lineStart
      return selectedHits(
        input.projectIds,
        patterns.map(() => 'd.path like ?').join(' or '),
        patterns
      )
        .filter((hit) => lineStart == null || inRange(hit))
        .map((hit) => strip(hit, inRange(hit) ? 4 : 1.8))
        .sort((a, b) => b.score - a.score || a.chunk_index - b.chunk_index)
        .slice(0, clampLimit(input.limit))
    },
    async chunkNeighbors(input) {
      if (!input.projectIds.length || !input.documentIds.length) return []
      const where = input.documentIds
        .map(() => '(c.document_id = ? and c.chunk_index between ? and ?)')
        .join(' or ')
      const params = input.documentIds.flatMap((id, i) => [id, input.from[i], input.to[i]])
      return selectedHits(input.projectIds, where, params).map((hit) => strip(hit, 0.35))
    },
    async projectIntros(projectIds) {
      if (!projectIds.length) return []
      return selectedHits(projectIds, 'c.chunk_index = 0', [], 100000)
        .filter((hit) => README_RE.test(hit.path) || PACKAGE_JSON_RE.test(hit.path))
        .sort(
          (a, b) => a.project_name.localeCompare(b.project_name) || a.path.localeCompare(b.path)
        )
        .slice(0, 50)
        .map((hit) => strip(hit, 1.2))
    },
    async projectFiles(projectIds) {
      if (!projectIds.length) return []
      const scope = visible()
      return all(
        `select p.id as project_id, p.name as project_name, p.source_type, p.files, d.path
           from rag_projects p left join rag_documents d on d.project_id = p.id
          where p.selected = 1 and ${scope.sql} and p.id in (${marks(projectIds.length)})
          order by p.name, d.path`,
        ...scope.params,
        ...projectIds
      )
    },
    async projectManifests(projectIds) {
      if (!projectIds.length) return []
      return selectedHits(projectIds, 'c.chunk_index = 0', [], 100000)
        .filter((hit) => MANIFEST_RE.test(hit.path))
        .sort(
          (a, b) => a.project_name.localeCompare(b.project_name) || a.path.localeCompare(b.path)
        )
        .slice(0, 24)
        .map((hit) => ({ project_name: hit.project_name, path: hit.path, content: hit.content }))
    },

    // The public Yellow Pages live in the hosted Supabase project only.
    async publicDirectories() {
      return []
    },
    async publicYellowPagesProjectIds() {
      return []
    }
  }
}
