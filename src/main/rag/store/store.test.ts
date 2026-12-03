import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { ftsQuery, sqliteStore } from './sqlite'
import { postgresStore } from './postgres'
import type { ChunkRow, DocumentRow, RagStore } from './types'

/**
 * One behaviour suite for every backend. SQLite always runs; Postgres runs when
 * TEST_DATABASE_URL points at a server with pgvector (CI's database job).
 */

const ALICE = randomUUID()
const BOB = randomUUID()

function unit(index: number): number[] {
  const v = new Array(1536).fill(0)
  v[index] = 1
  return v
}

function suite(
  name: string,
  open: () => Promise<{ store: RagStore; as: (id: string) => void; close: () => Promise<void> }>
): void {
  describe(`${name} store`, () => {
    let store: RagStore
    let as: (id: string) => void
    let close: () => Promise<void>
    let projectId: string
    const docs = { readme: randomUUID(), auth: randomUUID(), lock: randomUUID() }
    const chunk = {
      readme: randomUUID(),
      auth0: randomUUID(),
      auth1: randomUUID(),
      lock: randomUUID()
    }

    before(async () => {
      ;({ store, as, close } = await open())
      as(ALICE)
      projectId = await store.insertProject({
        ownerId: ALICE,
        name: 'payemm',
        source: 'local',
        location: `/tmp/payemm-${randomUUID()}`
      })
      const updated_at = new Date().toISOString()
      const doc = (id: string, path: string): DocumentRow => ({
        id,
        project_id: projectId,
        path,
        language: null,
        content_hash: 'h',
        byte_size: 10,
        updated_at
      })
      await store.insertDocument(doc(docs.readme, 'README.md'))
      await store.insertDocument(doc(docs.auth, 'src/auth/login.ts'))
      await store.insertDocument(doc(docs.lock, 'package-lock.json'))
      const row = (
        id: string,
        document_id: string,
        chunk_index: number,
        content: string,
        symbol: string | null = null
      ): ChunkRow => ({
        id,
        document_id,
        project_id: projectId,
        chunk_index,
        start_line: chunk_index * 10 + 1,
        end_line: chunk_index * 10 + 10,
        symbol,
        content
      })
      await store.insertChunks([
        row(chunk.readme, docs.readme, 0, 'Payemm is a payments app for small shops.'),
        row(
          chunk.auth0,
          docs.auth,
          0,
          'export function signIn(email) { return session }',
          'signIn'
        ),
        row(
          chunk.auth1,
          docs.auth,
          1,
          'export function refreshToken() { return token }',
          'refreshToken'
        ),
        row(chunk.lock, docs.lock, 0, 'signIn signIn signIn')
      ])
      await store.setChunkEmbeddings(
        [chunk.auth0, chunk.auth1, chunk.lock],
        [unit(1), unit(2), unit(1)]
      )
      await store.updateProject(projectId, { status: 'ready', files: 3, chunks: 4 })
    })

    after(async () => {
      await close()
    })

    test('lists and finds the owner’s project', async () => {
      const listed = await store.listProjects()
      assert.ok(
        listed.some((p) => p.id === projectId && p.status === 'ready' && p.selected === true)
      )
      const found = await store.getProject(projectId)
      assert.equal(found?.name, 'payemm')
      assert.equal(typeof found?.created_at, 'string')
      assert.ok(!Number.isNaN(Date.parse(found!.created_at)))
    })

    test('keeps other people’s projects private', async () => {
      as(BOB)
      assert.equal(await store.getProject(projectId), null)
      assert.equal(
        (await store.listProjects()).some((p) => p.id === projectId),
        false
      )
      assert.deepEqual(
        await store.searchKeyword({
          tsquery: 'signin',
          terms: ['signin'],
          projectIds: [projectId],
          limit: 5,
          like: ['%signin%'],
          pathLike: [],
          symbols: [],
          lineStart: null,
          lineEnd: null
        }),
        []
      )
      as(ALICE)
    })

    test('keyword search ranks symbol matches and skips lockfiles', async () => {
      const hits = await store.searchKeyword({
        tsquery: 'signin',
        terms: ['signin'],
        projectIds: [projectId],
        limit: 5,
        like: ['%signin%'],
        pathLike: [],
        symbols: ['signIn'],
        lineStart: null,
        lineEnd: null
      })
      assert.equal(hits[0]?.id, chunk.auth0)
      assert.equal(hits[0].project_name, 'payemm')
      assert.equal(
        hits.some((h) => h.path === 'package-lock.json'),
        false
      )
    })

    test('vector search returns the nearest chunk first', async () => {
      const hits = await store.searchVector(unit(2), [projectId], 3)
      assert.equal(hits[0]?.id, chunk.auth1)
      assert.ok(hits[0].score > 0.99)
      assert.equal(
        hits.some((h) => h.id === chunk.lock),
        false
      )
    })

    test('path search, neighbours, intros and file listing', async () => {
      const paths = await store.searchPaths({
        projectIds: [projectId],
        paths: ['%src/auth/login.ts%'],
        names: ['%login.ts%'],
        limit: 5,
        lineStart: 12,
        lineEnd: 12
      })
      assert.deepEqual(
        paths.map((h) => [h.id, h.score]),
        [[chunk.auth1, 4]]
      )
      const near = await store.chunkNeighbors({
        projectIds: [projectId],
        documentIds: [docs.auth],
        from: [0],
        to: [1]
      })
      assert.equal(near.length, 2)
      const intros = await store.projectIntros([projectId])
      assert.deepEqual(
        intros.map((h) => h.path),
        ['README.md']
      )
      const files = await store.projectFiles([projectId])
      // Row order follows the database's collation, so compare as a set.
      assert.deepEqual(files.map((f) => f.path).sort(), [
        'README.md',
        'package-lock.json',
        'src/auth/login.ts'
      ])
      const manifests = await store.projectManifests([projectId])
      assert.deepEqual(
        manifests.map((m) => m.path),
        ['package-lock.json']
      )
      const counts = new Map(
        (await store.documentChunkCounts(projectId)).map((r) => [r.document_id, Number(r.chunks)])
      )
      assert.equal(counts.get(docs.auth), 2)
    })

    test('index runs and document deletes', async () => {
      const run = await store.startIndexRun(projectId, 'none', 3)
      await store.finishIndexRun(run, 3, 4)
      await store.deleteDocuments([docs.lock])
      const left = await store.listDocuments(projectId)
      assert.equal(
        left.some((d) => d.id === docs.lock),
        false
      )
      // Deleted chunks must leave the keyword index too.
      const hits = await store.searchKeyword({
        tsquery: 'signin',
        terms: ['signin'],
        projectIds: [projectId],
        limit: 10,
        like: ['%___none___%'],
        pathLike: [],
        symbols: [],
        lineStart: null,
        lineEnd: null
      })
      assert.deepEqual(
        hits.map((h) => h.id),
        [chunk.auth0]
      )
    })

    test('only the owner can delete a project', async () => {
      await store.deleteOwnProject(BOB, projectId)
      assert.ok(await store.getProject(projectId))
      await store.deleteOwnProject(ALICE, projectId)
      assert.equal(await store.getProject(projectId), null)
    })
  })
}

suite('sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rowe-sqlite-'))
  let uid = ALICE
  const store = sqliteStore(join(dir, 'rowe.sqlite'), () => uid)
  return {
    store,
    as: (id) => (uid = id),
    close: async () => {
      await store.close?.()
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

const admin = process.env.TEST_DATABASE_URL
if (admin) {
  suite('postgres', async () => {
    const pg = (await import('pg')).default
    const name = `rowe_store_test_${process.pid}`
    const client = new pg.Client({ connectionString: admin })
    await client.connect()
    await client.query(`drop database if exists ${name}`)
    await client.query(`create database ${name}`)
    const url = new URL(admin)
    url.pathname = `/${name}`
    let uid = ALICE
    const root = join(__dirname, '../../../..')
    const store = postgresStore(url.toString(), () => uid, {
      authSql: readFileSync(join(__dirname, 'postgres-auth.sql'), 'utf8'),
      roweSql: readFileSync(
        join(root, 'supabase/migrations/20261203120000_rowe_schema.sql'),
        'utf8'
      )
    })
    return {
      store,
      as: (id) => (uid = id),
      close: async () => {
        await store.close?.()
        await client.query(`drop database if exists ${name} with (force)`)
        await client.end()
      }
    }
  })
}

describe('fts query', () => {
  test('quotes each term and drops quotes', () => {
    assert.equal(ftsQuery(['sign"in', 'token', ' ']), '"signin" OR "token"')
  })
})
