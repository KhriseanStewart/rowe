import { join } from 'path'

/**
 * Platform-specific shell used for the AI's run_shell tool.
 *
 * - Windows: Windows PowerShell 5.1 (always installed), launched by absolute path so a
 *   planted powershell.exe on PATH or in the cwd can't hijack it. The command is passed
 *   via -EncodedCommand, which sidesteps every Windows argument-quoting pitfall.
 * - macOS / Linux: bash as a login shell, as before.
 */
export type ShellInvocation = {
  file: string
  args: string[]
  /** Human-readable shell name, used in the AI tool description. */
  label: string
}

export type ShellPlatform = NodeJS.Platform

export function powershellPath(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || env.windir || 'C:\\Windows'
  return join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/**
 * Wraps the user's PowerShell so that:
 * - output is UTF-8 (Node decodes stdout as UTF-8; PowerShell defaults to the OEM code page),
 * - progress bars don't spam stderr,
 * - the exit code follows bash semantics — it reflects the *last* statement: 0 if it
 *   succeeded, a failing native command's own exit code, or 1 for a failing cmdlet.
 *   ($? must be read on the line straight after the command, before anything resets it.)
 */
export function wrapPowerShell(command: string): string {
  return [
    "$ProgressPreference = 'SilentlyContinue'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    '$global:LASTEXITCODE = 0',
    command,
    'if ($?) { exit 0 } elseif ($global:LASTEXITCODE) { exit $global:LASTEXITCODE } else { exit 1 }'
  ].join('\n')
}

export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

export function shellInvocation(
  command: string,
  platform: ShellPlatform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): ShellInvocation {
  if (platform === 'win32') {
    return {
      file: powershellPath(env),
      args: [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        encodePowerShell(wrapPowerShell(command))
      ],
      label: 'Windows PowerShell 5.1'
    }
  }
  return { file: '/bin/bash', args: ['-lc', command], label: 'bash' }
}

/** One-line hint for the AI's tool description so it writes commands for the right shell. */
export function shellToolHint(platform: ShellPlatform = process.platform): string {
  if (platform === 'win32') {
    return (
      '- run_shell { "command": "Windows PowerShell 5.1 command", "cwd"?: "project/subdir" } — this machine is Windows: ' +
      'write PowerShell, not bash (Get-ChildItem not ls -la, Select-String not grep, `;` to chain — `&&`/`||` do not exist in 5.1, ' +
      '$env:NAME for env vars). Non-admin only; blocked: elevation (RunAs), registry HKLM, system folders, and paths outside granted folders. ' +
      'The user must approve each command.'
    )
  }
  return (
    '- run_shell { "command": "bash -lc style command", "cwd"?: "project/subdir" } — non-admin only; ' +
    'blocked: sudo/su/pkexec and paths outside granted folders. The user must approve each command.'
  )
}

const BLOCKED_UNIX =
  /\b(sudo|pkexec|doas|su\b|chmod\s+[0-7]{3,4}\s+\/|chown\s+|launchctl|diskutil|csrutil|nvram|kextload|dscl|systemsetup)\b|\|\s*sudo\b/i

const BLOCKED_WINDOWS = new RegExp(
  [
    '\\brunas(\\.exe)?\\b',
    '-Verb\\s+["\']?RunAs\\b',
    '\\bSet-ExecutionPolicy\\b',
    '\\bbcdedit\\b',
    '\\bdiskpart\\b',
    '\\bformat(\\.com)?\\s+[a-z]:',
    '\\btakeown\\b',
    '\\bicacls\\b',
    '\\breg(\\.exe)?\\s+(add|delete|import|load|restore)\\b',
    '\\bHKLM:',
    '\\bHKEY_LOCAL_MACHINE\\b',
    '\\bsc(\\.exe)?\\s+(config|create|delete|stop)\\b',
    '\\b(Set|Add|Remove)-MpPreference\\b',
    '\\bvssadmin\\b',
    '\\bwevtutil\\s+cl\\b',
    '\\bnet(\\.exe)?\\s+(user|localgroup)\\b',
    '\\bschtasks(\\.exe)?\\s+/(create|change|delete)\\b',
    '\\b(New|Set|Remove)-LocalUser\\b',
    '\\bAdd-LocalGroupMember\\b'
  ].join('|'),
  'i'
)

const BLOCKED_PATH_UNIX = /(?:^|\s)(\/etc|\/System|\/private\/var|\/usr\/sbin|\/sbin)(?:\/|\s|$)/
const BLOCKED_PATH_WINDOWS =
  /\b[a-z]:[\\/]+(Windows|Program Files( \(x86\))?|ProgramData)\b|\$env:(windir|SystemRoot|ProgramFiles|ProgramData)\b|%(windir|SystemRoot|ProgramFiles|ProgramData)%|\bSystem32\b/i

/** Admin / privilege-escalation commands, checked against every platform's patterns. */
export function isBlockedShellCommand(command: string): boolean {
  return BLOCKED_UNIX.test(command) || BLOCKED_WINDOWS.test(command)
}

/** Commands that reference protected OS folders. */
export function targetsProtectedPath(command: string): boolean {
  return BLOCKED_PATH_UNIX.test(command) || BLOCKED_PATH_WINDOWS.test(command)
}
