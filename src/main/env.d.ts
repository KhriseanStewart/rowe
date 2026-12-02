// Secrets are deliberately NOT declared here: they are read from process.env at
// runtime (src/main/runtime-env.ts) so they never get inlined into the bundle.
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface ImportMetaEnv {}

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
