import { screen } from 'electron'
import type { ActiveAppInfo } from '../app-context'
import type { ScreenContext } from '../ax-context'
import { isExplorerWindow, officeDocumentKind, rememberedWindow } from './apps'
import { winRequest } from './uia'

export type WindowsAxSnapshot = {
  title?: string
  text: string
  selected?: string
  visible?: string
}

export type WindowsSources = {
  app: ActiveAppInfo
  browser: string
  pageText: string
  mail?: ScreenContext
  outlook?: ScreenContext
  ax: WindowsAxSnapshot
}

type Snapshot = {
  title?: string
  axTitle?: string
  selected?: string
  text?: string
  visible?: string
  url?: string
  pageText?: string
  browserSelection?: string
}

const TEXT_LIMIT = 8000
const BROWSER_SUFFIX =
  /\s+[-–—]\s+(google chrome|microsoft\W*edge|mozilla firefox|firefox|brave|opera|vivaldi|arc|comet)$/i

export async function readWindowsSources(input: {
  point: { x: number; y: number }
  appName: string
  browser: boolean
}): Promise<WindowsSources> {
  const front = rememberedWindow(input.appName)
  if (!front) {
    return { app: { appName: input.appName }, browser: '', pageText: '', ax: { text: '' } }
  }
  const physical = screen.dipToScreenPoint(input.point)
  const office = officeDocumentKind(front)
  const [snapshot, explorer, outlook, document] = await Promise.all([
    winRequest<Snapshot>(
      'snapshot',
      { hwnd: front.handle, x: physical.x, y: physical.y, browser: input.browser },
      4500
    ),
    isExplorerWindow(front)
      ? winRequest<{ files?: string[] | string }>('explorer', {
          hwnd: front.handle,
          title: front.title
        })
      : undefined,
    /outlook/i.test(input.appName) ? readOutlook() : undefined,
    office ? winRequest<{ path?: string }>('document', { app: office }) : undefined
  ])

  const files = toList(explorer?.files).slice(0, 20)
  const windowTitle = text(snapshot?.title) || front.title
  return {
    app: {
      appName: input.appName,
      windowTitle:
        (input.browser ? windowTitle.replace(BROWSER_SUFFIX, '') : windowTitle) || undefined,
      url: normalizeUrl(text(snapshot?.url)),
      document: text(document?.path) || files[0],
      files: files.length ? files : undefined
    },
    browser: text(snapshot?.browserSelection).slice(0, TEXT_LIMIT),
    pageText: text(snapshot?.pageText),
    outlook,
    ax: {
      title: text(snapshot?.axTitle) || undefined,
      text: text(snapshot?.text).slice(0, TEXT_LIMIT),
      selected: text(snapshot?.selected) || undefined,
      visible: text(snapshot?.visible) || undefined
    }
  }
}

export async function readWindowsSelection(point: { x: number; y: number }): Promise<string> {
  const physical = screen.dipToScreenPoint(point)
  const result = await winRequest<{ text?: string }>(
    'selection',
    { x: physical.x, y: physical.y },
    1200
  )
  return text(result?.text).slice(0, TEXT_LIMIT)
}

export async function focusWindowsReplyField(appName: string): Promise<boolean> {
  const front = rememberedWindow(appName)
  if (!front) {
    return false
  }
  const result = await winRequest<{ ok?: boolean }>('focusReply', { hwnd: front.handle }, 6000)
  return Boolean(result?.ok)
}

export async function openWindowsOutlookReply(): Promise<boolean> {
  const result = await winRequest<{ ok?: boolean }>('outlookReply', {}, 4000)
  return Boolean(result?.ok)
}

async function readOutlook(): Promise<ScreenContext | undefined> {
  const message = await winRequest<{ from?: string; subject?: string; body?: string }>(
    'outlook',
    {},
    3000
  )
  const body = text(message?.body)
  if (!body) {
    return undefined
  }
  const from = text(message?.from) || undefined
  const subject = text(message?.subject) || undefined
  return {
    source: 'outlook',
    from,
    subject,
    text: `From: ${from ?? ''}\nSubject: ${subject ?? ''}\n\n${body}`.slice(0, TEXT_LIMIT)
  }
}

function normalizeUrl(value: string): string | undefined {
  if (!value) {
    return undefined
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    return value
  }
  // Browsers hide the scheme in the address bar.
  return /^[^\s/]+\.[^\s/]+/.test(value) ? `https://${value}` : undefined
}

function toList(value: string[] | string | undefined): string[] {
  if (!value) {
    return []
  }
  return (Array.isArray(value) ? value : [value]).map((item) => item.trim()).filter(Boolean)
}

function text(value: unknown): string {
  if (typeof value !== 'string') {
    return ''
  }
  // Chromium marks embedded objects (images, iframes) with U+FFFC.
  return value
    .replace(/\uFFFC/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
