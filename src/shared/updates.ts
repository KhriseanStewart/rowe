export type UpdateState = {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'error' | 'unsupported'
  currentVersion: string
  version?: string
  progress?: number
  message?: string
  installMode: 'automatic' | 'installer'
}
