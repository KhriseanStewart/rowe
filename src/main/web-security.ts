import { app, ipcMain, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { join, resolve, sep } from 'path'
import { fileURLToPath } from 'url'

/**
 * App-wide web security:
 * - Only Rowe's own renderer pages (dev server or bundled out/renderer files) may call IPC.
 * - Links / window.open never open inside Rowe; safe ones (http, https, mailto) go to the
 *   system browser, everything else (file:, javascript:, custom protocols, …) is dropped.
 * - Rowe's own pages can't be navigated away to arbitrary sites.
 *
 * Import this module before any module that registers IPC handlers, so the guard is in
 * place before the first ipcMain.handle / ipcMain.on call.
 */

const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

export function isSafeExternalUrl(raw: string): boolean {
  try {
    return SAFE_EXTERNAL_PROTOCOLS.has(new URL(raw).protocol)
  } catch {
    return false
  }
}

/** Opens a URL in the user's browser only if it uses a safe protocol. */
export function openExternalSafe(raw: string): boolean {
  if (!isSafeExternalUrl(raw)) {
    console.warn('[rowe] blocked opening external URL with unsafe protocol:', raw.slice(0, 200))
    return false
  }
  void shell.openExternal(raw)
  return true
}

function devRendererOrigin(): string | undefined {
  const url = process.env['ELECTRON_RENDERER_URL']
  if (app.isPackaged || !url) return undefined
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

const rendererDir = resolve(join(__dirname, '../renderer'))

/** True when the URL is one of Rowe's own renderer pages. */
export function isTrustedRendererUrl(raw: string | undefined | null): boolean {
  if (!raw) return false
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  const devOrigin = devRendererOrigin()
  if (devOrigin && url.origin === devOrigin) return true
  if (url.protocol !== 'file:') return false
  let filePath: string
  try {
    filePath = resolve(fileURLToPath(url))
  } catch {
    return false
  }
  const base = rendererDir.endsWith(sep) ? rendererDir : rendererDir + sep
  const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin'
  return caseInsensitive
    ? filePath.toLowerCase().startsWith(base.toLowerCase())
    : filePath.startsWith(base)
}

type AnyIpcEvent = IpcMainEvent | IpcMainInvokeEvent

function senderUrl(event: AnyIpcEvent): string | undefined {
  try {
    return event.senderFrame?.url
  } catch {
    // senderFrame throws if the frame was destroyed / navigated mid-call.
    return undefined
  }
}

function isTrustedSender(event: AnyIpcEvent): boolean {
  return isTrustedRendererUrl(senderUrl(event))
}

function rejectMessage(channel: string, event: AnyIpcEvent): string {
  return `[rowe] blocked IPC "${channel}" from untrusted sender: ${String(senderUrl(event) ?? '<unknown>').slice(0, 200)}`
}

let ipcGuardInstalled = false

/** Wraps ipcMain so every handler/listener first checks the sender is a Rowe page. */
export function installIpcSenderGuard(): void {
  if (ipcGuardInstalled) return
  ipcGuardInstalled = true

  type Handler = Parameters<typeof ipcMain.handle>[1]
  type Listener = Parameters<typeof ipcMain.on>[1]

  const originalHandle = ipcMain.handle.bind(ipcMain)
  const originalHandleOnce = ipcMain.handleOnce.bind(ipcMain)
  const originalOn = ipcMain.on.bind(ipcMain)
  const originalOnce = ipcMain.once.bind(ipcMain)
  const originalRemove = ipcMain.removeListener.bind(ipcMain)

  const guardHandler =
    (channel: string, handler: Handler): Handler =>
    (event, ...args) => {
      if (!isTrustedSender(event)) {
        console.warn(rejectMessage(channel, event))
        throw new Error('Untrusted IPC sender')
      }
      return handler(event, ...args)
    }

  // Remember wrappers so removeListener(channel, original) still removes the guarded one.
  const wrapped = new WeakMap<Listener, Listener>()
  const guardListener = (channel: string, listener: Listener): Listener => {
    const guarded: Listener = (event, ...args) => {
      if (!isTrustedSender(event)) {
        console.warn(rejectMessage(channel, event))
        return
      }
      listener(event, ...args)
    }
    wrapped.set(listener, guarded)
    return guarded
  }

  ipcMain.handle = (channel, handler) => originalHandle(channel, guardHandler(channel, handler))
  ipcMain.handleOnce = (channel, handler) =>
    originalHandleOnce(channel, guardHandler(channel, handler))
  ipcMain.on = (channel, listener) => originalOn(channel, guardListener(channel, listener))
  ipcMain.addListener = ipcMain.on
  ipcMain.once = (channel, listener) => originalOnce(channel, guardListener(channel, listener))
  ipcMain.removeListener = (channel, listener) =>
    originalRemove(channel, wrapped.get(listener as Listener) ?? (listener as Listener))
  ipcMain.off = ipcMain.removeListener
}

let navigationGuardInstalled = false

/** Applies link / navigation rules to every webContents Rowe creates. */
export function installNavigationGuard(): void {
  if (navigationGuardInstalled) return
  navigationGuardInstalled = true

  app.on('web-contents-created', (_event, contents) => {
    // Never open new Electron windows from page content; hand safe links to the browser.
    contents.setWindowOpenHandler(({ url }) => {
      openExternalSafe(url)
      return { action: 'deny' }
    })

    // Rowe's own pages must not navigate elsewhere (e.g. a link clicked in chat).
    // Windows that intentionally browse external sites (GitHub sign-in) aren't on a
    // Rowe page, so they're unaffected.
    contents.on('will-navigate', (event, url) => {
      if (isTrustedRendererUrl(contents.getURL()) && !isTrustedRendererUrl(url)) {
        event.preventDefault()
        openExternalSafe(url)
      }
    })

    contents.on('will-attach-webview', (event) => {
      event.preventDefault()
    })
  })
}

installIpcSenderGuard()
installNavigationGuard()
