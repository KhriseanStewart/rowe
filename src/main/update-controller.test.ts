import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createUpdateController } from './update-controller'

class FakeUpdater extends EventEmitter {
  autoDownload = false
  autoInstallOnAppQuit = false
  allowDowngrade = true
  checks = 0
  downloads = 0
  installed = false
  checkForUpdates = async (): Promise<null> => {
    this.checks++
    return null
  }
  downloadUpdate = async (): Promise<string[]> => {
    this.downloads++
    return []
  }
  quitAndInstall = (): void => {
    this.installed = true
  }
}
function setup(
  mode: 'automatic' | 'installer' = 'automatic',
  supported = true
): {
  updater: FakeUpdater
  controller: ReturnType<typeof createUpdateController>
  installers: (string | undefined)[]
  prepared: () => boolean
} {
  const updater = new FakeUpdater()
  const installers: (string | undefined)[] = []
  let prepared = false
  const controller = createUpdateController(
    updater as unknown as Parameters<typeof createUpdateController>[0],
    {
      version: '1.0.1',
      supported,
      installMode: mode,
      publish: () => undefined,
      openInstaller: async (version) => {
        installers.push(version)
      },
      beforeInstall: () => {
        prepared = true
      }
    }
  )
  return { updater, controller, installers, prepared: () => prepared }
}
describe('application updates', () => {
  it('tracks progress and only permits installation once an update is ready', () => {
    const { updater, controller, prepared } = setup()
    controller.install()
    assert.equal(updater.installed, false)
    updater.emit('update-available', { version: '1.0.2' })
    updater.emit('download-progress', { percent: 45.5 })
    assert.equal(controller.getState().progress, 45.5)
    updater.emit('update-downloaded', { version: '1.0.2' })
    controller.install()
    assert(prepared())
    assert(updater.installed)
    assert(updater.autoDownload)
    assert(updater.autoInstallOnAppQuit)
    assert.equal(updater.allowDowngrade, false)
  })
  it('uses installer downloads on ad-hoc Mac builds and never invokes native installation', async () => {
    const { updater, controller, installers } = setup('installer')
    updater.emit('update-available', { version: '1.0.2' })
    await controller.download()
    controller.install()
    assert.deepEqual(installers, ['1.0.2'])
    assert.equal(updater.downloads, 0)
    assert.equal(updater.installed, false)
    assert.equal(updater.autoDownload, false)
  })
  it('deduplicates overlapping checks and makes network failures retryable', async () => {
    const { updater, controller } = setup()
    let finish!: () => void
    updater.checkForUpdates = () =>
      new Promise((resolve) => {
        updater.checks++
        finish = () => resolve(null)
      })
    const first = controller.check()
    await controller.check()
    assert.equal(updater.checks, 1)
    finish()
    await first
    updater.emit('error', new Error('network timeout'))
    assert.equal(controller.getState().status, 'error')
    assert.doesNotMatch(controller.getState().message ?? '', /timeout/)
  })
  it('treats an unpublished feed as no newer release and skips development checks', async () => {
    const { updater, controller } = setup()
    updater.emit('error', new Error('404 latest-mac.yml not found'))
    assert.equal(controller.getState().status, 'idle')
    const dev = setup('automatic', false)
    await dev.controller.check()
    assert.equal(dev.updater.checks, 0)
  })
})
