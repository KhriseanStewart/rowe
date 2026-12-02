import { BrowserWindow, screen } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { excludeFromCapture } from '../exclude-from-capture'
import { glassWindowOptions } from '../platform'
import type { MeetingState } from './session'
import {
  DEFAULT_MEETING_SIZE,
  MIN_MEETING_SIZE,
  resolveMeetingBounds
} from './window-bounds'

let meetingWindow: BrowserWindow | undefined
let placedOnce = false

export function createMeetingWindow(): BrowserWindow {
  if (meetingWindow && !meetingWindow.isDestroyed()) {
    return meetingWindow
  }

  // Opaque on Windows: transparent + acrylic + resize is a known freeze/jank source.
  const opaque = process.platform === 'win32'

  meetingWindow = new BrowserWindow({
    width: DEFAULT_MEETING_SIZE.width,
    height: DEFAULT_MEETING_SIZE.height,
    minWidth: MIN_MEETING_SIZE.width,
    minHeight: MIN_MEETING_SIZE.height,
    show: false,
    frame: false,
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    focusable: true,
    transparent: !opaque,
    hasShadow: true,
    backgroundColor: opaque ? '#141416' : '#00000000',
    ...(opaque ? {} : glassWindowOptions()),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  meetingWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  meetingWindow.setAlwaysOnTop(true, 'screen-saver', 1)
  excludeFromCapture(meetingWindow)
  placedOnce = false

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    meetingWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/meeting.html`)
  } else {
    meetingWindow.loadFile(join(__dirname, '../renderer/meeting.html'))
  }

  meetingWindow.on('closed', () => {
    meetingWindow = undefined
    placedOnce = false
  })

  return meetingWindow
}

/** Bring the overlay forward without wiping a user resize. */
export function showMeetingWindow(options?: { reposition?: boolean }): void {
  const win = createMeetingWindow()
  const forcePlace = Boolean(options?.reposition) || !placedOnce || !win.isVisible()

  if (forcePlace) {
    const point = screen.getCursorScreenPoint()
    const { workArea } = screen.getDisplayNearestPoint(point)
    const current = placedOnce ? win.getBounds() : undefined
    win.setBounds(resolveMeetingBounds(workArea, current), false)
    placedOnce = true
  }

  win.setAlwaysOnTop(true, 'screen-saver', 1)
  if (win.isMinimized()) {
    win.restore()
  }
  if (!win.isVisible()) {
    win.show()
  }
  win.moveTop()
}

export function hideMeetingWindow(): void {
  if (meetingWindow && !meetingWindow.isDestroyed()) {
    meetingWindow.hide()
  }
}

export function closeMeetingWindow(): void {
  if (meetingWindow && !meetingWindow.isDestroyed()) {
    meetingWindow.close()
  }
  meetingWindow = undefined
  placedOnce = false
}

export function sendMeetingState(state: MeetingState): void {
  if (!meetingWindow || meetingWindow.isDestroyed()) {
    return
  }
  meetingWindow.webContents.send('meeting:state', state)
}
