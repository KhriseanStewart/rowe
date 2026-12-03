import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { callMoppooTool, moppooToolPolicy, readToolResult } from './moppoo'

type Sent = { url: string; init: RequestInit }

function fakeFetch(status: number, body: unknown, sent: Sent[]): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    sent.push({ url, init })
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' }
    })
  }) as unknown as typeof fetch
}

describe('moppoo bridge', () => {
  test('calls /api/mcp as the signed-in person and parses the result', async () => {
    const sent: Sent[] = []
    const fetcher = fakeFetch(
      200,
      {
        jsonrpc: '2.0',
        id: 1,
        result: { content: [{ type: 'text', text: '[{"id":"w1","name":"Team","role":"admin"}]' }] }
      },
      sent
    )
    const result = await callMoppooTool(
      'list_workspaces',
      {},
      { fetcher, token: 'token-abc', url: 'https://moppoo.example' }
    )
    assert.equal(result.ok, true)
    assert.deepEqual(result.data, [{ id: 'w1', name: 'Team', role: 'admin' }])
    assert.equal(sent[0].url, 'https://moppoo.example/api/mcp')
    const headers = sent[0].init.headers as Record<string, string>
    assert.equal(headers.authorization, 'Bearer token-abc')
    const body = JSON.parse(String(sent[0].init.body))
    assert.equal(body.method, 'tools/call')
    assert.deepEqual(body.params, { name: 'list_workspaces', arguments: {} })
  })

  test('reports tool errors without throwing', () => {
    const result = readToolResult({
      content: [{ type: 'text', text: 'You need the editor role.' }],
      isError: true
    })
    assert.equal(result.ok, false)
    assert.equal(result.text, 'You need the editor role.')
  })

  test('surfaces an ended session', async () => {
    const fetcher = fakeFetch(
      401,
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'The session ended. Sign in again.' }
      },
      []
    )
    await assert.rejects(
      callMoppooTool('list_runs', {}, { fetcher, token: 't', url: 'https://moppoo.example' }),
      /session ended/
    )
  })

  test('refuses without a sign-in or a Moppoo address', async () => {
    await assert.rejects(
      callMoppooTool('list_runs', {}, { token: null, url: 'https://moppoo.example' }),
      /Sign in/
    )
    await assert.rejects(callMoppooTool('list_runs', {}, { token: 't', url: null }), /MOPPOO_URL/)
  })

  test('rejects odd tool names before calling anything', async () => {
    await assert.rejects(
      callMoppooTool('../admin', {}, { token: 't', url: 'https://moppoo.example' }),
      /not a Moppoo tool/
    )
  })

  test('policy lists the offered tools', () => {
    const policy = moppooToolPolicy([
      { name: 'list_workspaces', description: 'Lists workspaces.', inputSchema: {} }
    ])
    assert.match(policy, /list_workspaces: Lists workspaces\./)
    assert.equal(moppooToolPolicy([]), '')
  })
})
