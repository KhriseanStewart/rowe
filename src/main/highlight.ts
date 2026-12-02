import { BrowserWindow, screen } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { uIOhook, type UiohookMouseEvent } from 'uiohook-napi'
import { readAxHighlight } from './ax-context'
import { getCursorAppearance } from './cursor-kind'
import { getFrontmostApp } from './platform'
import { readWindowsSelection } from './win/context'

export type Highlight = {
  point: { x: number; y: number }
  appName: string
  text: string
}

const CHIP = { width: 132, height: 42 }
const DRAG_MIN_PX = 6
const SETTLE_MS = 120
const CHIP_TIMEOUT_MS = 6000
const LEFT_BUTTON = 1

let chipWindow: BrowserWindow | undefined
let watching = false
let pressed: { x: number; y: number; onText: boolean } | undefined
let current: Highlight | undefined
let hideTimer: ReturnType<typeof setTimeout> | undefined
let probeId = 0

export function startHighlightWatch(): void {
  if (watching) {
    return
  }
  watching = true
  createChipWindow()
  uIOhook.on('mousedown', onMouseDown)
  uIOhook.on('mouseup', onMouseUp)
  uIOhook.on('keydown', dismissHighlight)
  uIOhook.on('wheel', dismissHighlight)
  try {
    uIOhook.start()
  } catch (error) {
    console.error('[rowe] highlight watch could not start', error)
  }
}

export function stopHighlightWatch(): void {
  if (!watching) {
    return
  }
  watching = false
  uIOhook.off('mousedown', onMouseDown)
  uIOhook.off('mouseup', onMouseUp)
  uIOhook.off('keydown', dismissHighlight)
  uIOhook.off('wheel', dismissHighlight)
  try {
    uIOhook.stop()
  } catch {
    // Already stopped.
  }
  dismissHighlight()
  if (chipWindow && !chipWindow.isDestroyed()) {
    chipWindow.close()
  }
  chipWindow = undefined
}

export function takeHighlight(): Highlight | undefined {
  const highlight = current
  dismissHighlight()
  return highlight
}

export function dismissHighlight(): void {
  probeId += 1
  current = undefined
  pressed = undefined
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = undefined
  }
  if (chipWindow && !chipWindow.isDestroyed() && chipWindow.isVisible()) {
    chipWindow.hide()
  }
}

function onMouseDown(event: UiohookMouseEvent): void {
  if (event.button !== LEFT_BUTTON) {
    return
  }
  const point = screen.getCursorScreenPoint()
  if (insideChip(point)) {
    return
  }
  dismissHighlight()
  pressed = { x: event.x, y: event.y, onText: getCursorAppearance(point).kind === 'text' }
}

function onMouseUp(event: UiohookMouseEvent): void {
  const start = pressed
  pressed = undefined
  if (event.button !== LEFT_BUTTON || !start) {
    return
  }
  const dragged = Math.hypot(event.x - start.x, event.y - start.y) >= DRAG_MIN_PX
  if (dragged || event.clicks >= 2) {
    void probe(start.onText)
  }
}

async function probe(startedOnText: boolean): Promise<void> {
  const id = ++probeId
  await delay(SETTLE_MS)
  if (id !== probeId || !watching) {
    return
  }
  const point = screen.getCursorScreenPoint()
  const appName = await getFrontmostApp()
  if (id !== probeId || /^(rowe|electron)$/i.test(appName.trim())) {
    return
  }
  const text = (await readSelection(point)).trim()
  if (id !== probeId) {
    return
  }
  // Apps without accessible text still count when the drag began on text; the text is copied on click.
  if (text.length < 2 && !startedOnText) {
    return
  }
  current = { point, appName, text: text.length >= 2 ? text : '' }
  showChip(point)
}

async function readSelection(point: { x: number; y: number }): Promise<string> {
  try {
    if (process.platform === 'win32') {
      return await readWindowsSelection(point)
    }
    if (process.platform === 'darwin') {
      return readAxHighlight(point)
    }
  } catch {
    return ''
  }
  return ''
}

function showChip(point: { x: number; y: number }): void {
  createChipWindow()
  if (!chipWindow) {
    return
  }
  const { workArea } = screen.getDisplayNearestPoint(point)
  const x = Math.min(
    Math.max(point.x + 10, workArea.x + 4),
    workArea.x + workArea.width - CHIP.width - 4
  )
  const y = Math.min(
    Math.max(point.y + 14, workArea.y + 4),
    workArea.y + workArea.height - CHIP.height - 4
  )
  chipWindow.setBounds({ x, y, width: CHIP.width, height: CHIP.height }, false)
  chipWindow.setAlwaysOnTop(true, 'screen-saver', 2)
  chipWindow.showInactive()
  if (hideTimer) {
    clearTimeout(hideTimer)
  }
  hideTimer = setTimeout(dismissHighlight, CHIP_TIMEOUT_MS)
}

function insideChip(point: { x: number; y: number }): boolean {
  if (!chipWindow || chipWindow.isDestroyed() || !chipWindow.isVisible()) {
    return false
  }
  const bounds = chipWindow.getBounds()
  return (
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.height
  )
}

function createChipWindow(): void {
  if (chipWindow && !chipWindow.isDestroyed()) {
    return
  }
  chipWindow = new BrowserWindow({
    width: CHIP.width,
    height: CHIP.height,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    // Never take focus, or the highlight in the other app would be lost before it is read.
    focusable: false,
    transparent: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    ...(process.platform === 'darwin' ? { type: 'panel' as const } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })
  chipWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    chipWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/chip.html`)
  } else {
    chipWindow.loadFile(join(__dirname, '../renderer/chip.html'))
  }

  chipWindow.on('closed', () => {
    chipWindow = undefined
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}
