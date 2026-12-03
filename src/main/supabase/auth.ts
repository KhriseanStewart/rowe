import { randomUUID } from 'crypto'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'http'
import { userInfo } from 'os'
import { join } from 'path'
import { app, BrowserWindow } from 'electron'
import type { Session } from '@supabase/supabase-js'
import { localAccounts } from '../database'
import { supabase, supabaseReady } from './client'

/**
 * Sign-in for Rowe, through Supabase Auth: the same accounts Moppoo uses.
 * The session lives in the main process only. Windows get a plain summary of
 * the signed-in person over the auth:user event, never the tokens.
 */

export type RoweUser = {
  id: string
  email?: string
  name?: string
  avatar?: string
  provider?: string
}

const OAUTH_PORT = 8792
const OAUTH_REDIRECT = `http://127.0.0.1:${OAUTH_PORT}/auth/callback`

let current: RoweUser | null = null
let started = false
const listeners = new Set<(user: RoweUser | null) => void>()

function summarize(session: Session | null): RoweUser | null {
  const user = session?.user
  if (!user) return null
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>
  const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined
  return {
    id: user.id,
    email: user.email ?? undefined,
    name: text(meta.full_name) ?? text(meta.name) ?? text(meta.user_name),
    avatar: text(meta.avatar_url) ?? text(meta.picture),
    provider: text(user.app_metadata?.provider)
  }
}

function publish(next: RoweUser | null): void {
  const changed = next?.id !== current?.id
  current = next
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('auth:user', next)
  }
  if (changed) {
    for (const listener of listeners) listener(next)
  }
}

const LOCAL_SIGN_IN =
  'Rowe is using a local database, so there is no sign-in. Set ROWE_DATABASE=supabase to use accounts.'

/**
 * With a self-hosted database (Postgres or SQLite) there is one local person and
 * no sign-in. Their id is generated once and kept in the app's data folder.
 */
function localUser(): RoweUser {
  const file = join(app.getPath('userData'), 'local-user.json')
  let id: string | undefined
  if (existsSync(file)) {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { id?: unknown }
      if (typeof saved.id === 'string' && /^[0-9a-f-]{36}$/i.test(saved.id)) id = saved.id
    } catch {
      id = undefined
    }
  }
  if (!id) {
    id = randomUUID()
    writeFileSync(file, JSON.stringify({ id }), { mode: 0o600 })
  }
  let name: string | undefined
  try {
    name = userInfo().username || undefined
  } catch {
    name = undefined
  }
  return { id, name, provider: 'local' }
}

/** Restores the saved session and starts following sign-in changes. */
export async function startAuth(): Promise<RoweUser | null> {
  if (localAccounts()) {
    publish(localUser())
    return current
  }
  if (!supabaseReady()) return null
  if (!started) {
    started = true
    supabase().auth.onAuthStateChange((_event, session) => {
      // Supabase asks that no other Supabase call runs inside this callback.
      setTimeout(() => publish(summarize(session)), 0)
    })
  }
  const { data } = await supabase().auth.getSession()
  publish(summarize(data.session))
  return current
}

export function currentUser(): RoweUser | null {
  return current
}

export function onUserChange(listener: (user: RoweUser | null) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function signInWithPassword(email: string, password: string): Promise<RoweUser> {
  if (localAccounts()) throw new Error(LOCAL_SIGN_IN)
  const { data, error } = await supabase().auth.signInWithPassword({
    email: email.trim(),
    password
  })
  if (error || !data.session) throw new Error(error?.message || 'Sign-in failed.')
  publish(summarize(data.session))
  return current!
}

/** Returns null when the project requires email confirmation before the first sign-in. */
export async function signUpWithPassword(
  email: string,
  password: string
): Promise<RoweUser | null> {
  if (localAccounts()) throw new Error(LOCAL_SIGN_IN)
  const { data, error } = await supabase().auth.signUp({ email: email.trim(), password })
  if (error) throw new Error(error.message)
  if (!data.session) return null
  publish(summarize(data.session))
  return current
}

export async function sendPasswordReset(email: string): Promise<void> {
  if (localAccounts()) throw new Error(LOCAL_SIGN_IN)
  const { error } = await supabase().auth.resetPasswordForEmail(email.trim())
  if (error) throw new Error(error.message)
}

export async function signOut(): Promise<void> {
  if (localAccounts() || !supabaseReady()) return
  await supabase()
    .auth.signOut()
    .catch(() => undefined)
  publish(null)
}

/**
 * GitHub sign-in with PKCE. Supabase holds the GitHub OAuth app's secret, so
 * Rowe ships none. Returns GitHub's own access token when Supabase passes it
 * through, so Rowe can read the person's repositories without a second login.
 */
export async function signInWithGithub(): Promise<{
  user: RoweUser
  githubToken?: string
}> {
  if (localAccounts()) throw new Error(LOCAL_SIGN_IN)
  const { waitForCode, close } = await listenForCode()
  const window = new BrowserWindow({
    width: 480,
    height: 720,
    show: true,
    autoHideMenuBar: true,
    title: 'Sign in with GitHub'
  })
  try {
    const { data, error } = await supabase().auth.signInWithOAuth({
      provider: 'github',
      options: {
        redirectTo: OAUTH_REDIRECT,
        scopes: 'read:user repo',
        skipBrowserRedirect: true
      }
    })
    if (error || !data.url) throw new Error(error?.message || 'GitHub sign-in could not start.')
    await window.loadURL(data.url)
    const code = await Promise.race([
      waitForCode(),
      new Promise<string>((_, reject) => {
        window.on('closed', () => reject(new Error('GitHub sign-in was closed.')))
      })
    ])
    const exchanged = await supabase().auth.exchangeCodeForSession(code)
    if (exchanged.error || !exchanged.data.session) {
      throw new Error(exchanged.error?.message || 'GitHub sign-in failed.')
    }
    publish(summarize(exchanged.data.session))
    return {
      user: current!,
      githubToken: exchanged.data.session.provider_token ?? undefined
    }
  } finally {
    close()
    if (!window.isDestroyed()) window.close()
  }
}

function listenForCode(): Promise<{ waitForCode: () => Promise<string>; close: () => void }> {
  return new Promise((resolve, reject) => {
    let pending: { done: (code: string) => void; fail: (error: Error) => void } | undefined
    let received: string | undefined
    let failure: Error | undefined

    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (url.pathname !== '/auth/callback') {
        response.statusCode = 404
        response.end()
        return
      }
      const code = url.searchParams.get('code')
      const problem = url.searchParams.get('error_description') || url.searchParams.get('error')
      response.statusCode = 200
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      response.end(
        code
          ? '<p>You are signed in. You can close this window and return to Rowe.</p>'
          : '<p>Sign-in did not finish. Return to Rowe and try again.</p>'
      )
      if (code) {
        if (pending) pending.done(code)
        else received = code
      } else {
        const error = new Error(problem || 'GitHub sign-in did not return a code.')
        if (pending) pending.fail(error)
        else failure = error
      }
    })

    const waitForCode = (): Promise<string> =>
      new Promise((done, fail) => {
        if (received) return done(received)
        if (failure) return fail(failure)
        pending = { done, fail }
        setTimeout(() => fail(new Error('GitHub sign-in timed out.')), 180_000)
      })

    server.on('error', reject)
    server.listen(OAUTH_PORT, '127.0.0.1', () =>
      resolve({ waitForCode, close: () => server.close() })
    )
  })
}
