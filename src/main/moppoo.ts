import { accessToken } from './supabase/client'
import { localAccounts } from './database'

/**
 * Moppoo is Rowe's workflow subsystem: a separate, hosted app on the same
 * Supabase project. Rowe never reads Moppoo's tables. It calls Moppoo's MCP
 * endpoint (POST <MOPPOO_URL>/api/mcp, JSON-RPC) with the signed-in person's
 * Supabase access token, so Moppoo applies that person's workspace role and
 * row-level security exactly as it does in its own UI.
 */

export type MoppooTool = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export type MoppooCallResult = {
  ok: boolean
  text: string
  data?: unknown
}

// Tools that send messages, change workflows, or decide approvals. Rowe asks
// the person before running these on their behalf.
export const MOPPOO_ACTING_TOOLS = new Set([
  'create_from_template',
  'create_workflow',
  'update_workflow',
  'add_step',
  'update_step',
  'remove_step',
  'move_step',
  'publish_workflow',
  'run_workflow',
  'decide_run'
])

export function moppooUrl(): string | null {
  const url = (process.env.MOPPOO_URL || import.meta.env.MAIN_VITE_MOPPOO_URL || '').trim()
  return url ? url.replace(/\/+$/, '') : null
}

/** Moppoo knows people by their Supabase account, so it needs ROWE_DATABASE=supabase. */
export function moppooConfigured(): boolean {
  return moppooUrl() !== null && !localAccounts()
}

let nextId = 1
let cachedTools: { at: number; tools: MoppooTool[] } | undefined

async function rpc(
  method: string,
  params?: Record<string, unknown>,
  options?: { fetcher?: typeof fetch; token?: string | null; url?: string | null }
): Promise<unknown> {
  const base = options?.url !== undefined ? options.url : moppooUrl()
  if (!base) throw new Error('Moppoo is not set up. Add MOPPOO_URL to .env.')
  const token = options?.token !== undefined ? options.token : await accessToken()
  if (!token) throw new Error('Sign in to Rowe to use Moppoo workflows.')
  const response = await (options?.fetcher ?? fetch)(`${base}/api/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params: params ?? {} }),
    signal: AbortSignal.timeout(120_000)
  })
  const payload = (await response.json().catch(() => null)) as {
    result?: unknown
    error?: { message?: string }
  } | null
  if (response.status === 401) {
    throw new Error(payload?.error?.message || 'Moppoo did not accept the sign-in. Sign in again.')
  }
  if (!response.ok || !payload) {
    throw new Error(payload?.error?.message || `Moppoo answered ${response.status}.`)
  }
  if (payload.error) throw new Error(payload.error.message || 'Moppoo refused the request.')
  return payload.result
}

/** The tools Moppoo offers this person (cached for five minutes). */
export async function listMoppooTools(fresh = false): Promise<MoppooTool[]> {
  if (!fresh && cachedTools && Date.now() - cachedTools.at < 5 * 60_000) return cachedTools.tools
  const result = (await rpc('tools/list')) as { tools?: MoppooTool[] }
  const tools = Array.isArray(result?.tools) ? result.tools : []
  cachedTools = { at: Date.now(), tools }
  return tools
}

/** Turns an MCP tools/call result into text plus parsed JSON when there is any. */
export function readToolResult(result: unknown): MoppooCallResult {
  const value = result as { content?: Array<{ type?: string; text?: string }>; isError?: boolean }
  const text = (value?.content ?? [])
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
  let data: unknown
  try {
    data = text ? JSON.parse(text) : undefined
  } catch {
    data = undefined
  }
  return { ok: !value?.isError, text, data }
}

export async function callMoppooTool(
  name: string,
  args: Record<string, unknown> = {},
  options?: { fetcher?: typeof fetch; token?: string | null; url?: string | null }
): Promise<MoppooCallResult> {
  if (!/^[a-z_]{1,64}$/.test(name)) throw new Error('That is not a Moppoo tool name.')
  return readToolResult(await rpc('tools/call', { name, arguments: args }, options))
}

export type MoppooStatus = {
  configured: boolean
  url?: string
  connected: boolean
  workspaces?: Array<{ id: string; name: string; role: string }>
  error?: string
}

/** Checks the link by listing the person's Moppoo workspaces. */
export async function moppooStatus(): Promise<MoppooStatus> {
  const url = moppooUrl()
  if (!url) return { configured: false, connected: false }
  if (localAccounts()) {
    return {
      configured: true,
      url,
      connected: false,
      error: 'Moppoo needs a Rowe account. Switch ROWE_DATABASE to supabase and sign in.'
    }
  }
  try {
    const result = await callMoppooTool('list_workspaces')
    if (!result.ok) return { configured: true, url, connected: false, error: result.text }
    return {
      configured: true,
      url,
      connected: true,
      workspaces: Array.isArray(result.data)
        ? (result.data as MoppooStatus['workspaces'])
        : undefined
    }
  } catch (error) {
    return {
      configured: true,
      url,
      connected: false,
      error: error instanceof Error ? error.message : 'Moppoo could not be reached.'
    }
  }
}

/** Instructions for System AI, listing the tools Moppoo currently offers. */
export function moppooToolPolicy(tools: MoppooTool[]): string {
  if (!tools.length) return ''
  return [
    "Rowe is connected to Moppoo, the user's workflow automation app. You can build, test, and run Moppoo workflows as the user.",
    'Call a Moppoo tool with a rowe-tool fence: {"name":"moppoo","args":{"tool":"<tool name>","arguments":{...}}}.',
    'Start with list_workspaces. Read describe_steps before writing steps, and list_connections for connection and tool IDs.',
    'Always test_workflow before publish_workflow. Only use run_workflow or decide_run when the user asked for a real run or decision: runs send messages for real.',
    'Moppoo tools:',
    ...tools.map((tool) => `- ${tool.name}: ${tool.description}`)
  ].join(' ')
}
