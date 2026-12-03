import type { RoweUser as User } from './useRoweUser'

export async function trackPresence(
  _user: User,
  extras?: { github?: string; cursor?: boolean; platform?: string }
): Promise<void> {
  await window.api.trackUserPresence(extras)
}

/** The main process records each sign-in itself; this logs how the person signed in. */
export async function trackSignIn(user: User): Promise<void> {
  await window.api.trackUserEvent('login', { method: user.provider ?? 'email' })
}

export type PresenceStats = {
  activeLast5m: number
  activeLast24h: number
  users: number
}

export async function readPresenceStats(): Promise<PresenceStats | null> {
  try {
    return await window.api.getPresenceStats()
  } catch {
    return null
  }
}

export async function trackEvent(
  _user: User,
  name: string,
  payload?: Record<string, string | boolean>
): Promise<void> {
  await window.api.trackUserEvent(name, payload)
}
