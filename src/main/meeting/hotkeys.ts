import { globalShortcut } from 'electron'
import { meetingShortcuts, type MeetingShortcutAction } from '../platform'

let registered: string[] = []

export type MeetingHotkeyInfo = {
  action: MeetingShortcutAction
  label: string
  description: string
}

/**
 * Register Meeting Mode's global shortcuts. Returns the shortcuts that are active and
 * the labels of any another app already owns (Electron can't take those over).
 */
export function registerMeetingHotkeys(handlers: Record<MeetingShortcutAction, () => void>): {
  active: MeetingHotkeyInfo[]
  failed: string[]
} {
  unregisterMeetingHotkeys()
  const active: MeetingHotkeyInfo[] = []
  const failed: string[] = []
  for (const shortcut of meetingShortcuts()) {
    let ok = false
    try {
      ok = globalShortcut.register(shortcut.accelerator, handlers[shortcut.action])
    } catch {
      ok = false
    }
    if (ok) {
      registered.push(shortcut.accelerator)
      active.push({
        action: shortcut.action,
        label: shortcut.label,
        description: shortcut.description
      })
    } else {
      failed.push(shortcut.label)
    }
  }
  return { active, failed }
}

export function unregisterMeetingHotkeys(): void {
  for (const accelerator of registered) {
    try {
      globalShortcut.unregister(accelerator)
    } catch {
      // already gone
    }
  }
  registered = []
}
