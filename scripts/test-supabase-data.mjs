// Opt-in hosted integration audit. Uses two temporary accounts, removed in finally.
// Keep all three credentials in the environment; never add them to this file.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { createClient } from '@supabase/supabase-js'

export async function auditSupabaseData({ url, publishableKey, serviceKey }) {
  assert(
    url && publishableKey && serviceKey,
    'Set ROWE_TEST_SUPABASE_URL, ROWE_TEST_PUBLISHABLE_KEY and ROWE_TEST_SERVICE_KEY'
  )
  const options = { auth: { persistSession: false, autoRefreshToken: false } }
  const admin = createClient(url, serviceKey, options)
  const ids = []
  const checked = []
  const result = async (name, request) => {
    const { data, error } = await request
    assert.equal(error, null, `${name}: ${error?.message}`)
    checked.push(name)
    return data
  }
  const row = (data) => (Array.isArray(data) ? data[0] : data)
  try {
    const clients = []
    for (let i = 0; i < 2; i++) {
      const email = `rowe-audit-${randomUUID()}@example.invalid`
      const password = `${randomUUID()}aA1!`
      const created = await admin.auth.admin.createUser({ email, password, email_confirm: true })
      assert.equal(created.error, null, created.error?.message)
      ids.push(created.data.user.id)
      const client = createClient(url, publishableKey, options)
      const signed = await client.auth.signInWithPassword({ email, password })
      assert.equal(signed.error, null, signed.error?.message)
      clients.push(client)
    }
    const [client, other] = clients
    const db = client.schema('rowe')
    const foreign = other.schema('rowe')
    const session = await result('start_session', db.rpc('start_session', { p_platform: 'audit' }))
    assert.equal(row(session).user_id, ids[0])
    console.log(
      `start_session response shape: ${Array.isArray(session) ? 'array' : typeof session}`
    )
    await result(
      'track_presence',
      db.rpc('track_presence', { p_github: null, p_cursor: false, p_platform: 'audit' })
    )
    await result('sync_tokens_saved', db.rpc('sync_tokens_saved', { p_tokens: 10 }))
    await result('accounts.select', db.from('accounts').select('tokens_saved').maybeSingle())
    await result(
      'user_profiles.upsert',
      db.from('user_profiles').upsert({
        user_id: ids[0],
        username: 'Rowe audit',
        roles: [],
        preferred_style: 'concise',
        timezone: 'America/Jamaica'
      })
    )
    const profile = await result(
      'user_profiles.select',
      db.from('user_profiles').select('username,roles,preferred_style,timezone').maybeSingle()
    )
    assert.equal(profile.username, 'Rowe audit')
    const plan = await result('select_plan', db.rpc('select_plan', { p_plan_id: 'free' }))
    assert.equal(row(plan).plan_id, 'free')
    console.log(`select_plan response shape: ${Array.isArray(plan) ? 'array' : typeof plan}`)
    await result('user_plans.select', db.from('user_plans').select('*').maybeSingle())
    const usage = await result(
      'record_usage',
      db.rpc('record_usage', {
        p_source: 'audit',
        p_spend_usd: 0,
        p_prompt_tokens: 1,
        p_completion_tokens: 1,
        p_ask_count: 1
      })
    )
    assert.equal(row(usage).ask_count, 1)
    await result(
      'usage_logs.select',
      db
        .from('usage_logs')
        .select('id,at,source,openrouter_spend_usd,prompt_tokens,completion_tokens,ask_count')
        .order('at', { ascending: false })
        .limit(20)
    )
    await result(
      'user_events.insert',
      db.from('user_events').insert({ name: 'audit', payload: {} })
    )
    await result('presence_stats', db.rpc('presence_stats'))
    const source = `rowe-audit/${randomUUID()}`
    const project = await result(
      'rag_projects.insert',
      db
        .from('rag_projects')
        .insert({
          name: 'Rowe audit',
          source_type: 'github',
          source_ref: source,
          selected: true,
          status: 'indexing'
        })
        .select('id')
        .single()
    )
    const projectId = project.id
    await result(
      'rag_projects.get',
      db
        .from('rag_projects')
        .select('id,name,source_type,source_ref,selected,status,files,chunks,created_at,error')
        .eq('id', projectId)
        .maybeSingle()
    )
    await result(
      'rag_projects.findOwn',
      db
        .from('rag_projects')
        .select('id')
        .eq('owner_id', ids[0])
        .eq('source_ref', source)
        .maybeSingle()
    )
    await result(
      'rag_projects.list',
      db
        .from('rag_projects')
        .select('id')
        .neq('source_type', 'yellow_pages')
        .order('created_at', { ascending: false })
    )
    await result('rag_projects.names', db.from('rag_projects').select('name').in('id', [projectId]))
    await result(
      'rag_projects.update',
      db.from('rag_projects').update({ status: 'ready', files: 1, chunks: 1 }).eq('id', projectId)
    )
    const run = await result(
      'rag_index_runs.insert',
      db
        .from('rag_index_runs')
        .insert({ project_id: projectId, embedding_model: 'audit', files_seen: 1 })
        .select('id')
        .single()
    )
    const documentId = randomUUID()
    await result(
      'rag_documents.insert',
      db.from('rag_documents').insert({
        id: documentId,
        project_id: projectId,
        path: 'README.md',
        language: 'markdown',
        content_hash: 'audit',
        byte_size: 12,
        updated_at: new Date().toISOString()
      })
    )
    await result(
      'rag_documents.list',
      db
        .from('rag_documents')
        .select('id,path,content_hash')
        .eq('project_id', projectId)
        .order('id')
        .range(0, 999)
    )
    const chunkId = randomUUID()
    await result(
      'rag_chunks.insert',
      db.from('rag_chunks').insert({
        id: chunkId,
        document_id: documentId,
        project_id: projectId,
        chunk_index: 0,
        start_line: 1,
        end_line: 1,
        content: 'Rowe audit test content'
      })
    )
    await result(
      'document_chunk_counts',
      db.rpc('document_chunk_counts', { p_project_id: projectId }).range(0, 999)
    )
    const vector = `[${[1, ...Array(1535).fill(0)].join(',')}]`
    await result(
      'set_chunk_embeddings',
      db.rpc('set_chunk_embeddings', { p_ids: [chunkId], p_embeddings: [vector] })
    )
    const search = { p_project_ids: [projectId], p_limit: 5 }
    await result(
      'search_keyword',
      db.rpc('search_keyword', {
        ...search,
        p_tsquery: 'rowe',
        p_like: ['%rowe%'],
        p_path_like: [],
        p_symbols: [],
        p_line_start: null,
        p_line_end: null
      })
    )
    await result('search_vector', db.rpc('search_vector', { ...search, p_embedding: vector }))
    await result(
      'search_paths',
      db.rpc('search_paths', {
        ...search,
        p_paths: ['README.md'],
        p_names: [],
        p_line_start: null,
        p_line_end: null
      })
    )
    await result(
      'chunk_neighbors',
      db.rpc('chunk_neighbors', {
        p_project_ids: [projectId],
        p_document_ids: [documentId],
        p_from: [0],
        p_to: [1]
      })
    )
    await result('project_intros', db.rpc('project_intros', { p_project_ids: [projectId] }))
    await result(
      'project_files',
      db.rpc('project_files', { p_project_ids: [projectId] }).range(0, 999)
    )
    await result('project_manifests', db.rpc('project_manifests', { p_project_ids: [projectId] }))
    await result(
      'yellow_pages_directories.select',
      db
        .from('yellow_pages_directories')
        .select('id,name,status,entry_count,rag_project_id,error')
        .is('owner_id', null)
        .order('updated_at', { ascending: false })
    )
    await result(
      'public yellow_pages projects',
      db
        .from('rag_projects')
        .select('id')
        .is('owner_id', null)
        .eq('source_type', 'yellow_pages')
        .eq('status', 'ready')
    )
    const privateRows = await result(
      'RLS: project isolation',
      foreign.from('rag_projects').select('id').eq('id', projectId)
    )
    assert.deepEqual(privateRows, [])
    const privateProfile = await result(
      'RLS: profile isolation',
      foreign.from('user_profiles').select('username').eq('user_id', ids[0])
    )
    assert.deepEqual(privateProfile, [])
    const anonymous = createClient(url, publishableKey, options)
    const denied = await anonymous.schema('rowe').from('user_profiles').select('username')
    assert(denied.error, 'Anonymous users must not read Rowe profiles')
    checked.push('RLS: anonymous access denied')
    await result(
      'rag_index_runs.update',
      db
        .from('rag_index_runs')
        .update({ files_seen: 1, chunks_written: 1, finished_at: new Date().toISOString() })
        .eq('id', run.id)
    )
    await result('rag_documents.delete', db.from('rag_documents').delete().in('id', [documentId]))
    await result(
      'rag_projects.delete',
      db.from('rag_projects').delete().eq('id', projectId).eq('owner_id', ids[0])
    )
    console.log(`PASS: ${checked.length} hosted data-call and isolation checks`)
    return checked
  } finally {
    for (const id of ids) {
      const removed = await admin.auth.admin.deleteUser(id)
      assert.equal(
        removed.error,
        null,
        `Temporary audit account cleanup failed: ${removed.error?.message}`
      )
    }
    console.log(`Removed ${ids.length} temporary audit accounts`)
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await auditSupabaseData({
    url: process.env.ROWE_TEST_SUPABASE_URL,
    publishableKey: process.env.ROWE_TEST_PUBLISHABLE_KEY,
    serviceKey: process.env.ROWE_TEST_SERVICE_KEY
  })
}
