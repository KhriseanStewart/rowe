import type { AppUpdater } from 'electron-updater'
import type { UpdateState } from '../shared/updates'

type Updater = Pick<
  AppUpdater,
  | 'on'
  | 'checkForUpdates'
  | 'downloadUpdate'
  | 'quitAndInstall'
  | 'autoDownload'
  | 'autoInstallOnAppQuit'
  | 'allowDowngrade'
>

export type UpdateController = {
  getState: () => UpdateState
  check: () => Promise<UpdateState>
  download: () => Promise<UpdateState>
  install: () => UpdateState
  openInstaller: () => Promise<void>
}

export function createUpdateController(
  updater: Updater,
  options: {
    version: string
    supported: boolean
    installMode: UpdateState['installMode']
    publish: (state: UpdateState) => void
    openInstaller: (version?: string) => Promise<void>
    beforeInstall: () => void
  }
): UpdateController {
  let state: UpdateState = {
    status: options.supported ? 'idle' : 'unsupported',
    currentVersion: options.version,
    installMode: options.installMode
  }
  let checking = false
  const publish = (patch: Partial<UpdateState>): UpdateState => {
    state = { ...state, ...patch }
    options.publish({ ...state })
    return { ...state }
  }
  updater.autoDownload = options.installMode === 'automatic'
  updater.autoInstallOnAppQuit = options.installMode === 'automatic'
  updater.allowDowngrade = false
  const fail = (error: Error): UpdateState => {
    const unpublished =
      /404|No published versions|No releases|latest.*not found|Cannot find latest.*release artifacts/i.test(
        error.message
      )
    return publish({
      status: unpublished ? 'idle' : 'error',
      progress: undefined,
      message: unpublished
        ? 'Updates are not available right now. Check again later.'
        : 'Could not check or download this update. Try again or download the installer.'
    })
  }
  updater.on('checking-for-update', () => publish({ status: 'checking', message: undefined }))
  updater.on('update-available', (info) =>
    publish({ status: 'available', version: info.version, message: undefined })
  )
  updater.on('update-not-available', () =>
    publish({
      status: 'idle',
      version: undefined,
      progress: undefined,
      message: 'You’re up to date.'
    })
  )
  updater.on('download-progress', (progress) =>
    publish({
      status: 'downloading',
      progress: Math.max(0, Math.min(100, progress.percent)),
      message: undefined
    })
  )
  updater.on('update-downloaded', (info) =>
    publish({ status: 'downloaded', version: info.version, progress: 100, message: undefined })
  )
  updater.on('error', fail)
  return {
    getState: (): UpdateState => ({ ...state }),
    async check(): Promise<UpdateState> {
      if (!options.supported || checking || ['downloading', 'downloaded'].includes(state.status))
        return { ...state }
      checking = true
      publish({ status: 'checking', message: undefined })
      try {
        await updater.checkForUpdates()
      } catch (error) {
        fail(error instanceof Error ? error : new Error('Update check failed'))
      } finally {
        checking = false
      }
      return { ...state }
    },
    async download(): Promise<UpdateState> {
      if (state.status !== 'available') return { ...state }
      if (options.installMode === 'installer') {
        await options.openInstaller(state.version)
        return { ...state }
      }
      publish({ status: 'downloading', progress: 0, message: undefined })
      try {
        await updater.downloadUpdate()
      } catch (error) {
        fail(error instanceof Error ? error : new Error('Download failed'))
      }
      return { ...state }
    },
    install(): UpdateState {
      if (state.status !== 'downloaded' || options.installMode !== 'automatic') return { ...state }
      options.beforeInstall()
      updater.quitAndInstall(false, true)
      return { ...state }
    },
    async openInstaller(): Promise<void> {
      await options.openInstaller(state.version)
    }
  }
}
