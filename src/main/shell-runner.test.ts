import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'child_process'
import { mkdtempSync, realpathSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  isBlockedShellCommand,
  powershellPath,
  shellInvocation,
  shellToolHint,
  targetsProtectedPath
} from './shell-runner'

function run(
  command: string,
  cwd?: string
): Promise<{ code: number; stdout: string; stderr: string }> {
  const shell = shellInvocation(command)
  return new Promise((resolve) => {
    execFile(
      shell.file,
      shell.args,
      { cwd, windowsHide: true, timeout: 30_000 },
      (error, stdout, stderr) => {
        const code = error ? Number((error as { code?: number }).code ?? 1) : 0
        resolve({ code, stdout: String(stdout), stderr: String(stderr) })
      }
    )
  })
}

describe('shellInvocation', () => {
  test('uses absolute Windows PowerShell path with EncodedCommand on win32', () => {
    const inv = shellInvocation('Get-Date', 'win32', { SystemRoot: 'C:\\Windows' })
    assert.equal(inv.file, powershellPath({ SystemRoot: 'C:\\Windows' }))
    assert.match(inv.file, /System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/)
    assert.ok(inv.args.includes('-NoProfile'))
    assert.ok(inv.args.includes('-NonInteractive'))
    const encoded = inv.args[inv.args.indexOf('-EncodedCommand') + 1]
    assert.match(Buffer.from(encoded, 'base64').toString('utf16le'), /Get-Date/)
  })

  test('uses bash on macOS and Linux', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const inv = shellInvocation('ls -la', platform)
      assert.equal(inv.file, '/bin/bash')
      assert.deepEqual(inv.args, ['-lc', 'ls -la'])
    }
  })

  test('tool hint tells the model which shell to write for', () => {
    assert.match(shellToolHint('win32'), /PowerShell/)
    assert.match(shellToolHint('darwin'), /bash/)
  })
})

describe('blocklists', () => {
  test('blocks elevation and system changes on both platforms', () => {
    for (const cmd of [
      'sudo rm -rf /',
      'echo hi | sudo tee x',
      'Start-Process powershell -Verb RunAs',
      'runas /user:Administrator cmd',
      'Set-ExecutionPolicy Unrestricted',
      'reg add HKLM\\Software\\X /v y /d z',
      'Remove-Item HKLM:\\Software\\X',
      'bcdedit /set testsigning on',
      'format c:',
      'net user bob pass /add',
      'schtasks /create /tn x /tr calc'
    ]) {
      assert.equal(isBlockedShellCommand(cmd), true, cmd)
    }
  })

  test('allows normal developer commands', () => {
    for (const cmd of [
      'npm test',
      'git status; git log --oneline -5',
      'Get-ChildItem -Recurse -Filter *.ts | Select-String "TODO"',
      'Get-Process | Format-Table -AutoSize',
      'ls -la && grep -rn foo src',
      'python -m pytest'
    ]) {
      assert.equal(isBlockedShellCommand(cmd), false, cmd)
    }
  })

  test('flags protected system folders', () => {
    for (const cmd of [
      'Remove-Item C:\\Windows\\Temp\\x',
      'dir "C:\\Program Files (x86)"',
      'Get-ChildItem $env:windir',
      'cd %SystemRoot%',
      'cat /etc/passwd'
    ]) {
      assert.equal(targetsProtectedPath(cmd), true, cmd)
    }
    assert.equal(targetsProtectedPath('Get-ChildItem C:\\Users\\me\\Projects\\app'), false)
  })
})

describe('real PowerShell execution', { skip: process.platform !== 'win32' }, () => {
  test('runs a command and returns UTF-8 output', async () => {
    const r = await run('Write-Output "hello ✓ café"')
    assert.equal(r.code, 0, r.stderr)
    assert.equal(r.stdout.trim(), 'hello ✓ café')
  })

  test('handles quotes, $ and special characters without mangling', async () => {
    const r = await run(`$x = 'a "b" c'; Write-Output "$x & | > <"`)
    assert.equal(r.code, 0, r.stderr)
    assert.equal(r.stdout.trim(), 'a "b" c & | > <')
  })

  test('runs in the requested cwd', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rowe-shell-'))
    try {
      const r = await run('(Get-Location).Path', dir)
      assert.equal(r.code, 0, r.stderr)
      // tmpdir() may be an 8.3 short path (C:\Users\NATHAN~1\…); compare canonical paths.
      assert.equal(
        realpathSync.native(r.stdout.trim()).toLowerCase(),
        realpathSync.native(dir).toLowerCase()
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('propagates a native command exit code', async () => {
    const r = await run('cmd /c exit 7')
    assert.equal(r.code, 7)
  })

  test('a failing native command as the last statement keeps its exit code', async () => {
    const r = await run('Write-Output start; cmd /c exit 5')
    assert.equal(r.code, 5)
  })

  test('a failing cmdlet exits non-zero', async () => {
    const r = await run('Get-Item C:\\definitely\\not\\here\\rowe-xyz')
    assert.notEqual(r.code, 0)
  })

  test('success after an earlier native failure still exits 0', async () => {
    const r = await run('cmd /c exit 3; Write-Output ok')
    assert.equal(r.stdout.trim(), 'ok')
    assert.equal(r.code, 0)
  })
})
