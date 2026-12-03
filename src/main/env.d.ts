// Secrets are deliberately NOT declared here: they are read from process.env at
// runtime (src/main/runtime-env.ts) so they never get inlined into the bundle.

// Public, non-secret values that may be inlined at build time.
interface ImportMetaEnv {
  readonly MAIN_VITE_SUPABASE_URL?: string
  readonly MAIN_VITE_SUPABASE_PUBLISHABLE_KEY?: string
  readonly MAIN_VITE_MOPPOO_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module '*.ps1?raw' {
  const content: string
  export default content
}

declare module '@maliant-technologies/node-system-audio' {
  export class SystemAudioBuffer {
    constructor(options?: { retentionSeconds?: number; targetSampleRate?: number })
    start(): void
    stop(): void
    freeze(): void
    status(): { state: string; filledMs: number; error?: string }
    read(startMs: number, endMs: number): Buffer
  }
}

declare module '@kutalia/whisper-node-addon' {
  export function transcribe(options: Record<string, unknown>): Promise<{
    transcription: string[][] | string[]
  }>
}

declare module '*.sql?raw' {
  const content: string
  export default content
}
