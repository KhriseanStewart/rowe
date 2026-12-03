import type { BrowserWindow } from 'electron'

type CaptureWindow = Pick<BrowserWindow, 'isDestroyed' | 'setContentProtection' | 'on'>

/**
 * Hide a window from Zoom, Webex, and other screen-share / screenshot tools.
 * On Windows 10 2004+ this uses SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE).
 * Re-applies on show because Windows can drop the affinity after hide/show.
 */
export function excludeFromCapture(window: CaptureWindow): void {
  const apply = (): void => {
    if (window.isDestroyed()) {
      return
    }
    try {
      window.setContentProtection(true)
    } catch {
      // Older Electron builds or platforms without the API.
    }
  }

  apply()
  window.on('show', apply)
}
