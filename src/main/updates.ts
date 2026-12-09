import { app, BrowserWindow, ipcMain, shell } from 'electron'
import electronUpdater from 'electron-updater'
import { spawnSync } from 'node:child_process'
import { createUpdateController, type UpdateController } from './update-controller'

let currentController: UpdateController | undefined

export async function checkForUpdatesFromTray(): Promise<void> {
  await currentController?.check()
}

export function initUpdates(beforeInstall: () => void): void {
  let signedForUpdates = process.platform !== 'darwin'
  if (app.isPackaged && process.platform === 'darwin') {
    const result = spawnSync(
      '/usr/bin/codesign',
      ['-dv', '--verbose=2', app.getAppPath().replace(/\/Contents\/Resources\/app\.asar$/, '')],
      { encoding: 'utf8' }
    )
    signedForUpdates =
      result.status === 0 && /Authority=Developer ID Application:/.test(result.stderr)
  }
  const controller = createUpdateController(electronUpdater.autoUpdater, {
    version: app.getVersion(),
    supported: app.isPackaged && (process.platform === 'darwin' || process.platform === 'win32'),
    installMode: signedForUpdates ? 'automatic' : 'installer',
    publish: (state) => {
      for (const window of BrowserWindow.getAllWindows())
        if (!window.isDestroyed()) window.webContents.send('updates:state', state)
    },
    beforeInstall,
    openInstaller: async (version) => {
      const target =
        version && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)
          ? `https://github.com/KhriseanStewart/rowe/releases/download/v${version}/${process.platform === 'darwin' ? `rowe-${version}-${process.arch}.dmg` : `rowe-${version}-setup.exe`}`
          : 'https://github.com/KhriseanStewart/rowe/releases/latest'
      await shell.openExternal(target)
    }
  })
  currentController = controller
  ipcMain.handle('updates:state', () => controller.getState())
  ipcMain.handle('updates:check', () => controller.check())
  ipcMain.handle('updates:download', () => controller.download())
  ipcMain.handle('updates:install', () => controller.install())
  ipcMain.handle('updates:installer', () => controller.openInstaller())
  if (app.isPackaged) {
    const first = setTimeout(() => {
      void controller.check()
    }, 15_000)
    const repeat = setInterval(
      () => {
        void controller.check()
      },
      6 * 60 * 60 * 1000
    )
    first.unref()
    repeat.unref()
    app.once('before-quit', () => {
      clearTimeout(first)
      clearInterval(repeat)
    })
  }
}
