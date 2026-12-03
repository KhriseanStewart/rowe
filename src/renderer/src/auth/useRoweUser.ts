import { useEffect, useState } from 'react'

/** The signed-in person, as the main process reports it. Tokens never reach windows. */
export type RoweUser = {
  id: string
  email?: string
  name?: string
  avatar?: string
  provider?: string
}

export type RoweAuthState = {
  user: RoweUser | null
  loading: boolean
}

function same(a: RoweUser | null, b: RoweUser | null): boolean {
  return a?.id === b?.id && a?.email === b?.email && a?.name === b?.name && a?.avatar === b?.avatar
}

export function useRoweUser(): RoweAuthState {
  const [user, setUser] = useState<RoweUser | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    // Keep the same object while the person is unchanged, so token refreshes
    // don't look like a new sign-in to effects that depend on the user.
    const apply = (next: RoweUser | null): void => {
      if (!active) return
      setUser((current) => (same(current, next) ? current : next))
      setLoading(false)
    }
    const stop = window.api.onAuthUser(apply)
    void window.api
      .getAuthUser()
      .then(apply)
      .catch(() => apply(null))
    return () => {
      active = false
      stop()
    }
  }, [])

  return { user, loading }
}
