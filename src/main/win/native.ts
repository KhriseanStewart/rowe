import koffi from 'koffi'

export type ForegroundWindow = {
  hwnd: unknown
  handle: number
  pid: number
  exePath: string
  exeName: string
  title: string
}

type User32 = {
  GetForegroundWindow: () => unknown
  GetWindowThreadProcessId: (hwnd: unknown, pid: [number]) => number
  GetWindowTextW: (hwnd: unknown, text: Buffer, max: number) => number
  GetAsyncKeyState: (vk: number) => number
  keybd_event: (vk: number, scan: number, flags: number, extra: number) => void
  SetForegroundWindow: (hwnd: unknown) => boolean
  BringWindowToTop: (hwnd: unknown) => boolean
  ShowWindow: (hwnd: unknown, cmd: number) => boolean
  IsIconic: (hwnd: unknown) => boolean
  IsWindow: (hwnd: unknown) => boolean
  AttachThreadInput: (from: number, to: number, attach: boolean) => boolean
  OpenProcess: (access: number, inherit: boolean, pid: number) => unknown
  QueryFullProcessImageNameW: (
    process: unknown,
    flags: number,
    name: Buffer,
    size: [number]
  ) => boolean
  CloseHandle: (handle: unknown) => boolean
  GetCurrentThreadId: () => number
}

const VK = {
  shift: 0x10,
  control: 0x11,
  alt: 0x12,
  lwin: 0x5b,
  rwin: 0x5c
}
const KEYEVENTF_KEYUP = 0x0002
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
const SW_RESTORE = 9

let api: User32 | undefined

function user32(): User32 {
  if (api) {
    return api
  }
  const user = koffi.load('user32.dll')
  const kernel = koffi.load('kernel32.dll')
  api = {
    GetForegroundWindow: user.func('void * __stdcall GetForegroundWindow()'),
    GetWindowThreadProcessId: user.func(
      'uint32 __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32 *pid)'
    ),
    GetWindowTextW: user.func('int __stdcall GetWindowTextW(void *hwnd, void *text, int max)'),
    GetAsyncKeyState: user.func('int16 __stdcall GetAsyncKeyState(int vk)'),
    keybd_event: user.func(
      'void __stdcall keybd_event(uint8 vk, uint8 scan, uint32 flags, uintptr extra)'
    ),
    SetForegroundWindow: user.func('bool __stdcall SetForegroundWindow(void *hwnd)'),
    BringWindowToTop: user.func('bool __stdcall BringWindowToTop(void *hwnd)'),
    ShowWindow: user.func('bool __stdcall ShowWindow(void *hwnd, int cmd)'),
    IsIconic: user.func('bool __stdcall IsIconic(void *hwnd)'),
    IsWindow: user.func('bool __stdcall IsWindow(void *hwnd)'),
    AttachThreadInput: user.func(
      'bool __stdcall AttachThreadInput(uint32 from, uint32 to, bool attach)'
    ),
    OpenProcess: kernel.func(
      'void * __stdcall OpenProcess(uint32 access, bool inherit, uint32 pid)'
    ),
    QueryFullProcessImageNameW: kernel.func(
      'bool __stdcall QueryFullProcessImageNameW(void *process, uint32 flags, void *name, _Inout_ uint32 *size)'
    ),
    CloseHandle: kernel.func('bool __stdcall CloseHandle(void *handle)'),
    GetCurrentThreadId: kernel.func('uint32 __stdcall GetCurrentThreadId()')
  }
  return api
}

export function foregroundWindow(): ForegroundWindow | undefined {
  const u = user32()
  const hwnd = u.GetForegroundWindow()
  if (!hwnd) {
    return undefined
  }
  const pidOut: [number] = [0]
  u.GetWindowThreadProcessId(hwnd, pidOut)
  const pid = pidOut[0]
  const exePath = processPath(pid)
  return {
    hwnd,
    handle: Number(koffi.address(hwnd)),
    pid,
    exePath,
    exeName: exePath.split('\\').pop() ?? '',
    title: windowTitle(hwnd)
  }
}

export function windowTitle(hwnd: unknown): string {
  const buffer = Buffer.alloc(1024)
  const length = user32().GetWindowTextW(hwnd, buffer, 512)
  return length > 0 ? buffer.toString('utf16le', 0, length * 2).trim() : ''
}

function processPath(pid: number): string {
  if (!pid) {
    return ''
  }
  const u = user32()
  const handle = u.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
  if (!handle) {
    return ''
  }
  try {
    const buffer = Buffer.alloc(2048)
    const size: [number] = [1024]
    return u.QueryFullProcessImageNameW(handle, 0, buffer, size)
      ? buffer.toString('utf16le', 0, size[0] * 2)
      : ''
  } finally {
    u.CloseHandle(handle)
  }
}

export function modifiersHeld(): boolean {
  const u = user32()
  return [VK.control, VK.alt, VK.shift, VK.lwin, VK.rwin].some(
    (vk) => (u.GetAsyncKeyState(vk) & 0x8000) !== 0
  )
}

export function sendKey(key: string, ctrl = false): void {
  const u = user32()
  const vk = key.toUpperCase().charCodeAt(0)
  if (ctrl) {
    u.keybd_event(VK.control, 0, 0, 0)
  }
  u.keybd_event(vk, 0, 0, 0)
  u.keybd_event(vk, 0, KEYEVENTF_KEYUP, 0)
  if (ctrl) {
    u.keybd_event(VK.control, 0, KEYEVENTF_KEYUP, 0)
  }
}

export function focusWindow(hwnd: unknown): boolean {
  const u = user32()
  if (!hwnd || !u.IsWindow(hwnd)) {
    return false
  }
  if (u.IsIconic(hwnd)) {
    u.ShowWindow(hwnd, SW_RESTORE)
  }
  if (u.SetForegroundWindow(hwnd) && sameWindow(u.GetForegroundWindow(), hwnd)) {
    return true
  }

  // Windows only lets the foreground thread hand focus away, so borrow its input queue.
  const current = u.GetForegroundWindow()
  const foregroundThread = current ? u.GetWindowThreadProcessId(current, [0]) : 0
  const ownThread = u.GetCurrentThreadId()
  const attached =
    foregroundThread && foregroundThread !== ownThread
      ? u.AttachThreadInput(ownThread, foregroundThread, true)
      : false
  try {
    u.BringWindowToTop(hwnd)
    u.SetForegroundWindow(hwnd)
  } finally {
    if (attached) {
      u.AttachThreadInput(ownThread, foregroundThread, false)
    }
  }
  return sameWindow(u.GetForegroundWindow(), hwnd)
}

function sameWindow(left: unknown, right: unknown): boolean {
  return Boolean(left && right) && koffi.address(left) === koffi.address(right)
}
