import { useEffect, useState } from 'react'
import type { UpdateState } from '../../../shared/updates'

export default function UpdateControl(): React.JSX.Element {
  const [state, setState] = useState<UpdateState>({
    status: 'unsupported',
    currentVersion: '',
    installMode: 'installer'
  })
  const [actionError, setActionError] = useState('')
  useEffect(() => {
    const stop = window.api.onUpdateState(setState)
    void window.api
      .getUpdateState()
      .then((next) => {
        if (next) setState(next)
      })
      .catch(() => setActionError('Could not load update information. Try again.'))
    return stop
  }, [])
  const run = async (action: () => Promise<unknown>): Promise<void> => {
    setActionError('')
    try {
      await action()
    } catch {
      setActionError('Could not complete the update. Try again or download the installer.')
    }
  }
  const available = ['available', 'downloading', 'downloaded'].includes(state.status)
  const labels: Record<UpdateState['status'], string> = {
    idle: 'Updates',
    checking: 'Checking…',
    available: 'Update available',
    downloading: `Downloading ${Math.round(state.progress ?? 0)}%`,
    downloaded: 'Update ready',
    error: 'Check updates',
    unsupported: 'Updates'
  }
  return (
    <>
      <button
        type="button"
        className={`desktop-update-trigger desktop-toolbar-btn ${available ? 'has-update' : ''}`}
        aria-label="Updates"
        popoverTarget="rowe-updates-popover"
        title={labels[state.status]}
      >
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
        >
          <path d="M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5" />
        </svg>
        <span>{labels[state.status]}</span>
        {available ? <i aria-hidden="true" /> : null}
      </button>
      <div
        popover="auto"
        id="rowe-updates-popover"
        className="desktop-update-popover"
        aria-labelledby="updates-title"
      >
        <h2 id="updates-title">Updates</h2>
        {state.currentVersion ? <p>Rowe {state.currentVersion}</p> : null}
        <p role="status">
          {actionError ||
            state.message ||
            (state.status === 'unsupported'
              ? 'Updates are available in the installed macOS and Windows apps.'
              : state.status === 'downloaded'
                ? `Version ${state.version} is ready. Restart to finish installing.`
                : state.status === 'available'
                  ? `Version ${state.version} is available.`
                  : state.status === 'downloading'
                    ? 'Downloading in the background. You can keep working.'
                    : state.status === 'checking'
                      ? 'Looking for a new version…'
                      : 'Rowe checks for updates automatically.')}
        </p>
        {state.status === 'downloading' ? (
          <progress aria-label="Update download progress" value={state.progress ?? 0} max={100} />
        ) : null}
        {state.status === 'available' ? (
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            onClick={() => {
              void run(() => window.api.downloadUpdate())
            }}
          >
            {state.installMode === 'installer' ? 'Download installer' : 'Download update'}
          </button>
        ) : state.status === 'downloaded' ? (
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            onClick={() => {
              void run(() => window.api.installUpdate())
            }}
          >
            Restart & update
          </button>
        ) : ['idle', 'error'].includes(state.status) ? (
          <button
            type="button"
            className="ui-btn ui-btn-secondary"
            onClick={() => {
              void run(() => window.api.checkForUpdates())
            }}
          >
            Check for updates
          </button>
        ) : null}
        {state.status === 'error' || actionError ? (
          <button
            type="button"
            className="ui-link"
            onClick={() => {
              void run(() => window.api.openUpdateInstaller())
            }}
          >
            Download installer instead
          </button>
        ) : null}
      </div>
    </>
  )
}
