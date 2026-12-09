import { FormEvent, useEffect, useState } from 'react'
import RoweMark from '../components/RoweMark'
import VoiceOrb from '../components/VoiceOrb'
import { trackEvent, trackPresence, trackSignIn } from './presence'
import { hydrateLocalProfileContext, saveUserProfile, type UserProfile } from './profile'
import { getUserPlan, SELECTABLE_PLANS, saveUserPlan, type PlanId, type UserPlan } from './plan'
import { useRoweUser } from './useRoweUser'

type AuthStatus = {
  trayAsked: boolean
  trayEnabled: boolean
  trayFileAccess?: boolean
  github?: { login: string; name?: string; avatar?: string }
  cursor: boolean
  platform: string
  githubOAuth?: boolean
  supabase?: boolean
}

type AuthScreensProps = {
  status: AuthStatus | null
  onStatus: (status: AuthStatus) => void
}

function StartupSplash({ detail }: { detail: string }): React.JSX.Element {
  return (
    <div className="ui-overlay">
      <div className="ui-card ui-startup">
        <VoiceOrb className="mx-auto h-36 w-36" label="Rowe starting" />
        <p className="ui-kicker" style={{ marginTop: 16 }}>
          Rowe
        </p>
        <h2 className="ui-title">Getting ready</h2>
        <p className="ui-copy">{detail}</p>
      </div>
    </div>
  )
}

export default function AuthScreens({ status, onStatus }: AuthScreensProps): React.JSX.Element {
  const { user, loading: authLoading } = useRoweUser()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [githubToken, setGithubToken] = useState('')
  const [cursorKey, setCursorKey] = useState('')
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [tab, setTab] = useState<'oauth' | 'key'>('oauth')
  const [cursorTab, setCursorTab] = useState<'dashboard' | 'key'>('dashboard')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [setupError, setSetupError] = useState('')
  const [setupReload, setSetupReload] = useState(0)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [profileLoading, setProfileLoading] = useState(() => Boolean(user))
  const [profileForm, setProfileForm] = useState<UserProfile>({ username: '', roles: [] })
  const [plan, setPlan] = useState<UserPlan | null>(null)
  const [planLoading, setPlanLoading] = useState(() => Boolean(user))
  const ready = status == null || status.supabase !== false
  const [notice, setNotice] = useState('')

  // When the signed-in user changes, clear the previous user's profile/plan and mark
  // loading (adjusted during render; the effect below only does the async work).
  const [loadedUser, setLoadedUser] = useState(user)
  if (loadedUser !== user) {
    setLoadedUser(user)
    setProfile(null)
    setSetupError('')
    setProfileForm({ username: user?.name || '', roles: [] })
    setPlan(null)
    setProfileLoading(Boolean(user))
    setPlanLoading(Boolean(user))
  }

  useEffect(() => {
    if (!user) return
    let cancelled = false
    void (async () => {
      try {
        await trackSignIn(user).catch(() => undefined)
        const [nextProfile, nextPlan] = await Promise.all([
          hydrateLocalProfileContext(user),
          getUserPlan(user)
        ])
        if (cancelled) return
        setProfile(nextProfile)
        if (nextProfile) setProfileForm(nextProfile)
        setPlan(nextPlan)
        if (nextPlan) {
          await window.api
            .updatePlan({
              planId: nextPlan.planId,
              planName: nextPlan.planName,
              priceUsd: nextPlan.priceUsd,
              openRouterBudgetUsd: nextPlan.openRouterBudgetUsd,
              status: 'active',
              openRouterSpendUsd: nextPlan.usage.openRouterSpendUsd,
              promptTokens: nextPlan.usage.promptTokens,
              completionTokens: nextPlan.usage.completionTokens,
              askCount: nextPlan.usage.askCount,
              periodKey: nextPlan.usage.periodKey
            })
            .catch(() => undefined)
        }
      } catch {
        if (!cancelled)
          setSetupError('Could not load your account details. Check your connection and try again.')
      } finally {
        if (!cancelled) {
          setProfileLoading(false)
          setPlanLoading(false)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [user, setupReload])

  useEffect(() => {
    if (!user || !status) {
      return
    }
    void trackPresence(user, {
      github: status.github?.login,
      cursor: status.cursor,
      platform: status.platform
    }).catch(() => undefined)
    const timer = window.setInterval(() => {
      void trackPresence(user, {
        github: status.github?.login,
        cursor: status.cursor,
        platform: status.platform
      }).catch(() => undefined)
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [user, status])

  const run = async (work: () => Promise<void>): Promise<void> => {
    setError('')
    setBusy(true)
    try {
      await work()
    } catch (caught) {
      setError(authErrorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const saveProfile = (event: FormEvent): void => {
    event.preventDefault()
    if (!user) return
    void run(async () => {
      const withTimezone: UserProfile = {
        username: profileForm.username.trim() || user.name || 'You',
        roles: [],
        preferredStyle: profileForm.preferredStyle,
        timezone: profileForm.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone
      }
      await saveUserProfile(user, withTimezone)
      setProfile(withTimezone)
    })
  }

  const signInEmail = (event: FormEvent): void => {
    event.preventDefault()
    void run(async () => {
      setNotice('')
      if (mode === 'signup') {
        if (password !== confirmPassword) {
          throw new Error('Passwords do not match.')
        }
        const created = await window.api.signUp({ email: email.trim(), password })
        if (!created) {
          setNotice('Check your email to confirm your account, then log in.')
          setMode('signin')
        }
      } else {
        await window.api.signIn({ email: email.trim(), password })
      }
    })
  }

  const signInGithub = (): void => {
    void run(async () => {
      const wasSignedIn = Boolean(user)
      onStatus(await window.api.connectGithubOAuth())
      if (wasSignedIn && user) {
        await trackEvent(user, 'connect_github', { method: 'oauth' })
      }
    })
  }

  const saveGithubKey = (event: FormEvent): void => {
    event.preventDefault()
    void run(async () => {
      onStatus(await window.api.connectGithub(githubToken))
      if (user) {
        await trackEvent(user, 'connect_github', { method: 'pat' })
      }
    })
  }

  const saveCursorKey = (event: FormEvent): void => {
    event.preventDefault()
    void run(async () => {
      onStatus(await window.api.connectCursorKey(cursorKey))
      if (user) {
        await trackEvent(user, 'connect_cursor', { method: 'key' })
      }
    })
  }

  if (!ready) {
    return (
      <div className="ui-overlay">
        <div className="ui-card">
          <RoweMark />
          <h2 className="ui-title">Supabase isn’t set up</h2>
          <p className="ui-copy">
            Add <code>SUPABASE_URL</code> and <code>SUPABASE_PUBLISHABLE_KEY</code> to{' '}
            <code>.env</code>, then restart Rowe.
          </p>
        </div>
      </div>
    )
  }

  if (authLoading || status == null || (user != null && (profileLoading || planLoading))) {
    return (
      <StartupSplash
        detail={
          authLoading || status == null
            ? 'Checking sign-in and local settings…'
            : profileLoading
              ? 'Loading your profile…'
              : 'Loading your plan…'
        }
      />
    )
  }

  if (user && setupError) {
    return (
      <div className="ui-overlay">
        <div className="ui-card">
          <RoweMark />
          <h2 className="ui-title">Let’s try that again</h2>
          <p className="ui-copy" role="alert">
            {setupError}
          </p>
          <button
            type="button"
            className="ui-btn ui-btn-primary mt-5"
            onClick={() => {
              setSetupError('')
              setProfileLoading(true)
              setPlanLoading(true)
              setSetupReload((value) => value + 1)
            }}
          >
            Try again
          </button>
        </div>
      </div>
    )
  }

  if (!user) {
    return (
      <div className="ui-overlay">
        <div className="ui-card">
          <RoweMark />
          <p className="ui-kicker" style={{ marginTop: 16 }}>
            Rowe
          </p>
          <h2 className="ui-title">{mode === 'signup' ? 'Create your account' : 'Welcome back'}</h2>
          <p className="ui-copy">Sign in, then connect GitHub and Cursor.</p>

          <div className="ui-stack">
            {status?.githubOAuth ? (
              <>
                <button
                  type="button"
                  className="ui-btn ui-btn-primary"
                  disabled={busy}
                  onClick={signInGithub}
                >
                  {busy ? 'Opening GitHub…' : 'Continue with GitHub'}
                </button>
                <div className="ui-divider">or</div>
              </>
            ) : null}

            <form className="flex flex-col gap-4" onSubmit={signInEmail}>
              <label className="ui-field">
                <span className="ui-label">Email</span>
                <input
                  className="ui-input"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  required
                />
              </label>
              <label className="ui-field">
                <span className="ui-label">Password</span>
                <input
                  className="ui-input"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  required
                />
              </label>
              {mode === 'signup' ? (
                <label className="ui-field">
                  <span className="ui-label">Confirm password</span>
                  <input
                    className="ui-input"
                    type="password"
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    autoComplete="new-password"
                    required
                  />
                </label>
              ) : null}
              {notice ? <p className="ui-copy">{notice}</p> : null}
              {error ? <p className="ui-error">{error}</p> : null}
              <button type="submit" disabled={busy} className="ui-btn ui-btn-secondary">
                {mode === 'signup' ? 'Create account' : 'Log in with email'}
              </button>
            </form>

            <button
              type="button"
              className="ui-link self-center"
              onClick={() => {
                setError('')
                setConfirmPassword('')
                setMode(mode === 'signin' ? 'signup' : 'signin')
              }}
            >
              {mode === 'signin' ? 'Create new account' : 'Already have an account?'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (!profile) {
    return (
      <div className="ui-overlay">
        <div className="ui-card ui-card-wide">
          <div className="flex items-start gap-3">
            <RoweMark className="size-10 shrink-0" />
            <div className="min-w-0">
              <h2 className="ui-title">Make Rowe yours</h2>
              <p className="ui-copy">Choose how Rowe addresses you. Everything here is optional.</p>
            </div>
          </div>

          <form className="ui-stack" onSubmit={saveProfile}>
            <section className="ui-section">
              <label className="ui-field">
                <span className="ui-label">Display name</span>
                <input
                  className="ui-input"
                  maxLength={60}
                  value={profileForm.username}
                  onChange={(event) =>
                    setProfileForm({ ...profileForm, username: event.target.value })
                  }
                  placeholder={user.name || 'How should Rowe address you?'}
                  autoFocus
                />
              </label>
            </section>
            <section className="ui-section">
              <label className="ui-field">
                <span className="ui-label">Preferred response style</span>
                <div className="ui-chip-grid">
                  {['Concise', 'Practical', 'Detailed'].map((style) => {
                    const on =
                      (profileForm.preferredStyle || '').toLowerCase() === style.toLowerCase()
                    return (
                      <button
                        type="button"
                        key={style}
                        className="ui-chip"
                        data-on={on}
                        aria-pressed={on}
                        onClick={() =>
                          setProfileForm({
                            ...profileForm,
                            preferredStyle: on ? '' : style.toLowerCase()
                          })
                        }
                      >
                        {style}
                      </button>
                    )
                  })}
                </div>
              </label>
            </section>

            {error ? <p className="ui-error">{error}</p> : null}
            <button type="submit" disabled={busy} className="ui-btn ui-btn-primary">
              {busy ? 'Saving…' : 'Continue'}
            </button>
          </form>
        </div>
      </div>
    )
  }

  if (!plan) {
    const choosePlan = (planId: PlanId): void => {
      if (!user) return
      void run(async () => {
        const next = await saveUserPlan(user, planId)
        setPlan(next)
      })
    }

    return (
      <div className="ui-overlay">
        <div className="ui-card ui-card-wide">
          <div className="flex items-start gap-3">
            <RoweMark className="size-10 shrink-0" />
            <div className="min-w-0">
              <p className="ui-kicker">Plan</p>
              <h2 className="ui-title">Choose how you’ll use Rowe</h2>
              <p className="ui-copy">
                A plan is required for chat, companion, and System AI. Free is available while we
                test, with a $9 monthly AI usage budget.
              </p>
            </div>
          </div>

          <div className="ui-stack">
            {SELECTABLE_PLANS.map((item) => (
              <button
                key={item.id}
                type="button"
                className="ui-plan-card"
                disabled={busy}
                onClick={() => choosePlan(item.id)}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="ui-section-title" style={{ margin: 0 }}>
                      {item.name}
                      {item.testing ? ' · Testing' : ''}
                    </p>
                    <p className="ui-copy" style={{ marginTop: 6 }}>
                      {item.blurb}
                    </p>
                  </div>
                  <p className="ui-plan-price">
                    {item.priceUsd === 0 ? 'Free' : `$${item.priceUsd}`}
                    {item.priceUsd > 0 ? <span>/mo</span> : null}
                  </p>
                </div>
                <p className="ui-plan-meta">
                  Monthly AI budget · ${item.openRouterBudgetUsd.toFixed(0)}
                </p>
              </button>
            ))}
            {error ? <p className="ui-error">{error}</p> : null}
          </div>
        </div>
      </div>
    )
  }

  if (!status?.github || !status.cursor) {
    return (
      <div className="ui-overlay">
        <div className="ui-card ui-card-wide">
          <div className="flex items-start gap-3">
            <RoweMark className="size-10 shrink-0" />
            <div className="min-w-0">
              <p className="ui-kicker">{user.email || user.name || 'Signed in'}</p>
              <h2 className="ui-title">Connect Rowe</h2>
              <p className="ui-copy">
                Link GitHub for reference projects and Cursor for workspace edits.
              </p>
            </div>
          </div>

          <div className="ui-stack">
            {!status?.github ? (
              <section className="ui-section">
                <p className="ui-section-title">GitHub</p>
                <div className="ui-tabs" role="tablist">
                  <button
                    type="button"
                    className="ui-tab"
                    data-on={tab === 'oauth'}
                    onClick={() => setTab('oauth')}
                  >
                    Connect
                  </button>
                  <button
                    type="button"
                    className="ui-tab"
                    data-on={tab === 'key'}
                    onClick={() => setTab('key')}
                  >
                    Use a token
                  </button>
                </div>
                {tab === 'oauth' ? (
                  <button
                    type="button"
                    className="ui-btn ui-btn-primary"
                    disabled={busy || !status?.githubOAuth}
                    onClick={signInGithub}
                  >
                    {status?.githubOAuth
                      ? 'Continue with GitHub'
                      : 'Add GITHUB_CLIENT_ID to enable this'}
                  </button>
                ) : (
                  <form className="flex flex-col gap-3" onSubmit={saveGithubKey}>
                    <input
                      className="ui-input"
                      value={githubToken}
                      onChange={(event) => setGithubToken(event.target.value)}
                      placeholder="ghp_…"
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      className="ui-link self-start"
                      onClick={() => {
                        void window.api.openGithubToken()
                      }}
                    >
                      Create a repo/contents token
                    </button>
                    <button
                      type="submit"
                      disabled={busy || !githubToken.trim()}
                      className="ui-btn ui-btn-secondary"
                    >
                      Save GitHub token
                    </button>
                  </form>
                )}
              </section>
            ) : (
              <p className="ui-copy" style={{ marginTop: 0 }}>
                GitHub connected · {status.github.login}
              </p>
            )}

            {!status?.cursor ? (
              <section className="ui-section">
                <p className="ui-section-title">Cursor</p>
                <p className="ui-copy" style={{ marginTop: 0 }}>
                  Cursor does not offer a public OAuth app yet. Open the dashboard, copy an API key,
                  then paste it here.
                </p>
                <div className="ui-tabs" role="tablist">
                  <button
                    type="button"
                    className="ui-tab"
                    data-on={cursorTab === 'dashboard'}
                    onClick={() => setCursorTab('dashboard')}
                  >
                    Open dashboard
                  </button>
                  <button
                    type="button"
                    className="ui-tab"
                    data-on={cursorTab === 'key'}
                    onClick={() => setCursorTab('key')}
                  >
                    Paste key
                  </button>
                </div>
                {cursorTab === 'dashboard' ? (
                  <button
                    type="button"
                    className="ui-btn ui-btn-primary"
                    onClick={() => {
                      void window.api.openCursorDashboard()
                      setCursorTab('key')
                    }}
                  >
                    Open Cursor to get a key
                  </button>
                ) : (
                  <form className="flex flex-col gap-3" onSubmit={saveCursorKey}>
                    <input
                      className="ui-input"
                      value={cursorKey}
                      onChange={(event) => setCursorKey(event.target.value)}
                      placeholder="key_…"
                      type="password"
                      autoComplete="off"
                    />
                    <button
                      type="submit"
                      disabled={busy || !cursorKey.trim()}
                      className="ui-btn ui-btn-secondary"
                    >
                      Save Cursor key
                    </button>
                  </form>
                )}
              </section>
            ) : (
              <p className="ui-copy" style={{ marginTop: 0 }}>
                Cursor key saved
              </p>
            )}

            {error ? <p className="ui-error">{error}</p> : null}
            <button
              type="button"
              className="ui-link self-center"
              onClick={() => {
                void window.api.signOut().catch(() => undefined)
              }}
            >
              Log out
            </button>
          </div>
        </div>
      </div>
    )
  }

  return <></>
}

function authErrorMessage(caught: unknown): string {
  const message = caught instanceof Error ? caught.message : ''
  // Errors from the main process arrive as "Error invoking remote method ...: Error: <message>".
  const text = message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  if (/already registered|already been registered/i.test(text)) {
    return 'That email already has an account. Log in instead.'
  }
  if (/invalid login credentials/i.test(text)) {
    return 'Email or password is incorrect.'
  }
  if (/email not confirmed/i.test(text)) {
    return 'Confirm your email first. Check your inbox for the link.'
  }
  if (/password should be at least/i.test(text)) {
    return text
  }
  if (/fetch failed|network/i.test(text)) {
    return 'Could not reach Supabase. Check your connection and try again.'
  }
  return text || 'Something went wrong'
}
