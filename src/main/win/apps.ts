import { foregroundWindow, type ForegroundWindow } from './native'
import { winRequest } from './uia'

const KNOWN_APPS: Record<string, string> = {
  'chrome.exe': 'Google Chrome',
  'msedge.exe': 'Microsoft Edge',
  'firefox.exe': 'Firefox',
  'brave.exe': 'Brave Browser',
  'opera.exe': 'Opera',
  'vivaldi.exe': 'Vivaldi',
  'arc.exe': 'Arc',
  'comet.exe': 'Comet',
  'explorer.exe': 'File Explorer',
  'outlook.exe': 'Microsoft Outlook',
  'olk.exe': 'Outlook',
  'winword.exe': 'Microsoft Word',
  'excel.exe': 'Microsoft Excel',
  'powerpnt.exe': 'Microsoft PowerPoint',
  'onenote.exe': 'OneNote',
  'notepad.exe': 'Notepad',
  'code.exe': 'Visual Studio Code',
  'cursor.exe': 'Cursor',
  'slack.exe': 'Slack',
  'discord.exe': 'Discord',
  'ms-teams.exe': 'Microsoft Teams',
  'teams.exe': 'Microsoft Teams',
  'zoom.exe': 'Zoom',
  'zoom.us.exe': 'Zoom',
  'CptHost.exe': 'Zoom',
  'webex.exe': 'Webex',
  'webexhost.exe': 'Webex',
  'CiscoCollabHost.exe': 'Webex',
  'whatsapp.exe': 'WhatsApp',
  'telegram.exe': 'Telegram',
  'windowsterminal.exe': 'Windows Terminal'
}

const TERMINALS = new Set([
  'windowsterminal.exe',
  'wt.exe',
  'openconsole.exe',
  'conhost.exe',
  'cmd.exe',
  'powershell.exe',
  'pwsh.exe',
  'mintty.exe',
  'alacritty.exe',
  'wezterm-gui.exe',
  'putty.exe'
])

const OFFICE_DOCUMENTS: Record<string, string> = {
  'winword.exe': 'word',
  'excel.exe': 'excel',
  'powerpnt.exe': 'powerpoint'
}

const described = new Map<string, string>()
const remembered = new Map<string, ForegroundWindow>()

export async function frontmostWindowsApp(): Promise<string> {
  const front = foregroundWindow()
  if (!front) {
    return ''
  }
  const name = await appName(front)
  if (name) {
    remembered.set(name, front)
  }
  return name
}

export function rememberedWindow(name: string): ForegroundWindow | undefined {
  return remembered.get(name)
}

export function isTerminalWindow(front: ForegroundWindow | undefined): boolean {
  return Boolean(front && TERMINALS.has(front.exeName.toLowerCase()))
}

export function officeDocumentKind(front: ForegroundWindow | undefined): string | undefined {
  return front ? OFFICE_DOCUMENTS[front.exeName.toLowerCase()] : undefined
}

export function isExplorerWindow(front: ForegroundWindow | undefined): boolean {
  return front?.exeName.toLowerCase() === 'explorer.exe'
}

async function appName(front: ForegroundWindow): Promise<string> {
  if (front.pid === process.pid) {
    return 'Rowe'
  }
  const exe = front.exeName.toLowerCase()
  if (KNOWN_APPS[exe]) {
    return KNOWN_APPS[exe]
  }
  // Store apps all run inside ApplicationFrameHost, whose title is the real app name.
  if (exe === 'applicationframehost.exe') {
    return front.title.split(' - ').pop()?.trim() || front.title
  }
  if (!front.exePath) {
    return front.title
  }
  const cached = described.get(front.exePath)
  if (cached) {
    return cached
  }
  const info = await winRequest<{ name?: string; product?: string }>(
    'describe',
    { path: front.exePath },
    1500
  )
  const name = info?.name?.trim() || info?.product?.trim() || titleCase(exe.replace(/\.exe$/, ''))
  described.set(front.exePath, name)
  return name
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
