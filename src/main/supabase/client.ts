import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app, safeStorage } from 'electron'
import { dataErrorMessage } from './data-errors'
import { createClient, type SupabaseClient, type SupportedStorage } from '@supabase/supabase-js'

/**
 * Rowe's one connection to the shared Supabase project (the same project Moppoo
 * uses). The desktop app only ever holds the publishable key and the signed-in
 * person's session, so row-level security decides what it can read and write.
 * There is no database connection string in the app.
 */

export type SupabaseConfig = { url: string; key: string }

// URL and publishable key are public values, so they may be inlined at build
// time (MAIN_VITE_*). SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY in the runtime
// .env override them, which is handy for pointing a dev build at a local stack.
export function supabaseConfig(): SupabaseConfig | null {
  const url = (process.env.SUPABASE_URL || import.meta.env.MAIN_VITE_SUPABASE_URL || '').trim()
  const key = (
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    import.meta.env.MAIN_VITE_SUPABASE_PUBLISHABLE_KEY ||
    ''
  ).trim()
  if (!url || !key) return null
  return { url: url.replace(/\/+$/, ''), key }
}

export function supabaseReady(): boolean {
  return supabaseConfig() !== null
}

/**
 * Keeps the session in <userData>/supabase-session.json, encrypted with the OS
 * keychain (safeStorage) when it is available.
 */
function sessionStorage(): SupportedStorage {
  const path = (): string => join(app.getPath('userData'), 'supabase-session.json')
  const read = (): Record<string, string> => {
    try {
      if (!existsSync(path())) return {}
      const raw = readFileSync(path())
      const text =
        raw.subarray(0, 4).toString() === 'enc:'
          ? safeStorage.decryptString(raw.subarray(4))
          : raw.toString('utf8')
      return JSON.parse(text) as Record<string, string>
    } catch {
      return {}
    }
  }
  const write = (data: Record<string, string>): void => {
    mkdirSync(app.getPath('userData'), { recursive: true })
    const text = JSON.stringify(data)
    if (safeStorage.isEncryptionAvailable()) {
      writeFileSync(path(), Buffer.concat([Buffer.from('enc:'), safeStorage.encryptString(text)]), {
        mode: 0o600
      })
    } else {
      writeFileSync(path(), text, { mode: 0o600 })
    }
  }
  return {
    getItem: (key) => read()[key] ?? null,
    setItem: (key, value) => {
      const data = read()
      data[key] = value
      write(data)
    },
    removeItem: (key) => {
      const data = read()
      delete data[key]
      write(data)
    }
  }
}

let client: SupabaseClient | undefined

export function supabase(): SupabaseClient {
  if (client) return client
  const config = supabaseConfig()
  if (!config) {
    throw new Error(
      'Supabase is not set up. Add SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (or the MAIN_VITE_ versions) to .env.'
    )
  }
  client = createClient(config.url, config.key, {
    global: {
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          signal: init?.signal
            ? AbortSignal.any([init.signal, AbortSignal.timeout(20_000)])
            : AbortSignal.timeout(20_000)
        })
    },
    auth: {
      storage: sessionStorage(),
      storageKey: 'rowe-auth',
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      flowType: 'pkce'
    }
  })
  return client
}

/** Rowe's own tables and functions. RLS scopes everything to the signed-in person. */
export function db(): ReturnType<SupabaseClient['schema']> {
  return supabase().schema('rowe')
}

/** The current access token, refreshed if needed. Used to call Moppoo as this person. */
export async function accessToken(): Promise<string | null> {
  if (!supabaseReady()) return null
  const { data } = await supabase().auth.getSession()
  return data.session?.access_token ?? null
}

type Result<T> = { data: T | null; error: { message: string; code?: string } | null }

/** Unwraps a Supabase result, turning an error into a thrown Error. */
export function must<T>(result: Result<T>, fallback = 'The request to Supabase failed.'): T {
  if (result.error) {
    console.warn('[rowe:data]', result.error.code ?? 'request-failed')
    throw new Error(
      result.error.message || result.error.code ? dataErrorMessage(result.error) : fallback,
      { cause: result.error }
    )
  }
  return result.data as T
}

/** PostgREST caps each response at 1000 rows; this pages through larger results. */
export async function selectAll<T>(
  page: (from: number, to: number) => PromiseLike<Result<T[]>>,
  size = 1000
): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += size) {
    const batch = must(await page(from, from + size - 1)) ?? []
    rows.push(...batch)
    if (batch.length < size) return rows
  }
}
