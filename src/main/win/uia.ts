import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import script from './uia-helper.ps1?raw'

type Pending = (value: unknown) => void

let child: ChildProcessWithoutNullStreams | undefined
let ready: Promise<boolean> | undefined
let markReady: ((ok: boolean) => void) | undefined
let buffer = ''
let nextId = 1
let quitHooked = false
const pending = new Map<number, Pending>()

export function warmWinHelper(): void {
  if (process.platform === 'win32') {
    void start()
  }
}

export function stopWinHelper(): void {
  const proc = child
  child = undefined
  ready = undefined
  settleAll()
  proc?.kill()
}

export async function winRequest<T>(
  cmd: string,
  args: Record<string, unknown> = {},
  timeoutMs = 2500
): Promise<T | undefined> {
  if (process.platform !== 'win32') {
    return undefined
  }
  if (!(await start()) || !child) {
    return undefined
  }
  const proc = child
  const id = nextId++
  return new Promise<T | undefined>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      resolve(undefined)
      // A hung UI Automation call blocks every later request, so start over.
      if (child === proc) {
        stopWinHelper()
      }
    }, timeoutMs)
    pending.set(id, (value) => {
      clearTimeout(timer)
      resolve(value as T | undefined)
    })
    proc.stdin.write(`${JSON.stringify({ id, cmd, args })}\n`)
  })
}

function start(): Promise<boolean> {
  if (child && ready) {
    return ready
  }
  if (!quitHooked) {
    quitHooked = true
    app.on('will-quit', stopWinHelper)
  }

  let file: string
  try {
    file = scriptPath()
  } catch (error) {
    console.error('[rowe] win helper script', error)
    return Promise.resolve(false)
  }

  const proc = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-File', file],
    { windowsHide: true }
  )
  child = proc
  buffer = ''
  ready = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 20_000)
    markReady = (ok) => {
      clearTimeout(timer)
      resolve(ok)
    }
  })

  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk: string) => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line) {
        handleLine(line)
      }
      index = buffer.indexOf('\n')
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk: string) => {
    console.error('[rowe] win helper', chunk.trim())
  })
  const onExit = (): void => {
    if (child === proc) {
      child = undefined
      ready = undefined
      markReady?.(false)
      settleAll()
    }
  }
  proc.on('exit', onExit)
  proc.on('error', onExit)
  return ready
}

function handleLine(line: string): void {
  let message: { ready?: boolean; id?: number; ok?: boolean; result?: unknown }
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (message.ready) {
    markReady?.(true)
    return
  }
  if (typeof message.id !== 'number') {
    return
  }
  const settle = pending.get(message.id)
  pending.delete(message.id)
  settle?.(message.ok ? message.result : undefined)
}

function settleAll(): void {
  for (const settle of pending.values()) {
    settle(undefined)
  }
  pending.clear()
}

function scriptPath(): string {
  const dir = join(app.getPath('userData'), 'win')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'uia-helper.ps1')
  // Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
  const body = `\ufeff${script}`
  if (!existsSync(file) || readFileSync(file, 'utf8') !== body) {
    writeFileSync(file, body, 'utf8')
  }
  return file
}
