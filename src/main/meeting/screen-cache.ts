import { screen } from 'electron'
import { readScreenContext, type ScreenContext } from '../ax-context'
import { getFrontmostApp } from '../platform'

/**
 * Screen context for meeting answers, read ahead of time.
 *
 * Reading the focused window (UI Automation on Windows) can take a second or more,
 * which used to sit in front of every answer. Instead we refresh it when a question
 * is heard, and answering waits only briefly for a fresh read before falling back to
 * the cached one (or none).
 */
export type CachedScreenContext = { at: number; appName: string; context: ScreenContext }

const FRESH_MS = 15_000
const STALE_MS = 90_000

let cache: CachedScreenContext | undefined
let inflight: Promise<CachedScreenContext | undefined> | undefined

/** Start a background refresh (no-op if one is already running). */
export function prefetchScreenContext(): Promise<CachedScreenContext | undefined> {
  if (inflight) {
    return inflight
  }
  const run = (async (): Promise<CachedScreenContext | undefined> => {
    try {
      const point = screen.getCursorScreenPoint()
      const appName = await getFrontmostApp()
      const context = await readScreenContext({ point, appName, selection: '' })
      cache = { at: Date.now(), appName, context }
      return cache
    } catch (error) {
      console.warn('[rowe] meeting screen context', error)
      return cache
    } finally {
      inflight = undefined
    }
  })()
  inflight = run
  return run
}

/**
 * Screen context to use for an answer right now: the cached read if it's fresh,
 * otherwise a new read if it finishes within `maxWaitMs`, otherwise a recent stale one.
 */
export async function screenContextForAnswer(
  maxWaitMs = 700
): Promise<CachedScreenContext | undefined> {
  if (cache && Date.now() - cache.at < FRESH_MS) {
    return cache
  }
  const pending = prefetchScreenContext()
  const timedOut = new Promise<undefined>((resolve) => setTimeout(resolve, maxWaitMs))
  const result = await Promise.race([pending, timedOut])
  if (result && Date.now() - result.at < FRESH_MS) {
    return result
  }
  return cache && Date.now() - cache.at < STALE_MS ? cache : undefined
}

export function clearScreenContextCache(): void {
  cache = undefined
}
