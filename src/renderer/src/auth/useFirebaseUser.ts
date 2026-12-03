import { useEffect, useState } from 'react'
import { onAuthStateChanged, type User } from 'firebase/auth'
import { firebaseReady, getFirebaseAuth } from '../lib/firebase'

export type FirebaseAuthState = {
  user: User | null
  loading: boolean
}

export function useFirebaseUser(): FirebaseAuthState {
  const [user, setUser] = useState<User | null>(null)
  // Loading only while Firebase is configured and hasn't reported auth state yet.
  const [loading, setLoading] = useState(() => firebaseReady())

  useEffect(() => {
    if (!firebaseReady()) return
    return onAuthStateChanged(getFirebaseAuth(), (next) => {
      setUser(next)
      setLoading(false)
    })
  }, [])

  return { user, loading }
}
