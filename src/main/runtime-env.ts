import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'

/**
 * Loads secrets (API keys, DB URL, OAuth config) into process.env at runtime.
 *
 * These values must never be inlined into the bundle via import.meta.env — anything
 * inlined ships inside the packaged app where anyone can extract it.
 *
 * Lookup order (earlier wins; real environment variables always win over files):
 *   dev:      <project>/.env.local, <project>/.env
 *   packaged: <userData>/.env
 */
function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line
      .slice(0, eq)
      .trim()
      .replace(/^export\s+/, '')
    let value = line.slice(eq + 1).trim()
    const quoted = /^(['"])(.*)\1$/.exec(value)
    if (quoted) {
      value = quoted[2]
    } else {
      const hash = value.search(/\s#/)
      if (hash >= 0) value = value.slice(0, hash).trim()
    }
    out[key] = value
  }
  return out
}

function candidateFiles(): string[] {
  if (app.isPackaged) {
    return [join(app.getPath('userData'), '.env')]
  }
  const root = app.getAppPath()
  return [join(root, '.env.local'), join(root, '.env')]
}

let loaded = false

export function loadRuntimeEnv(): void {
  if (loaded) return
  loaded = true
  for (const file of candidateFiles()) {
    if (!existsSync(file)) continue
    try {
      const values = parseEnvFile(readFileSync(file, 'utf8'))
      for (const [key, value] of Object.entries(values)) {
        if (process.env[key] === undefined) process.env[key] = value
      }
    } catch (error) {
      console.warn('[rowe] could not read env file', file, error)
    }
  }
}

loadRuntimeEnv()
