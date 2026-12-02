export type AudioCaptureStatus = {
  running: boolean
  filledMs: number
  error?: string
}

type SystemAudioBufferLike = {
  start: () => void
  stop: () => void
  freeze?: () => void
  status: () => { filledMs?: number; running?: boolean }
  read: (startMs: number, endMs: number) => Uint8Array | ArrayBuffer
  peaks?: (n: number) => Float32Array | number[]
}

let buffer: SystemAudioBufferLike | undefined
let loadError: string | undefined

async function loadBuffer(): Promise<SystemAudioBufferLike> {
  if (buffer) {
    return buffer
  }
  if (loadError) {
    throw new Error(loadError)
  }
  try {
    const mod = (await import('@maliant-technologies/node-system-audio')) as {
      SystemAudioBuffer: new (opts?: { retentionSeconds?: number }) => SystemAudioBufferLike
      default?: {
        SystemAudioBuffer: new (opts?: { retentionSeconds?: number }) => SystemAudioBufferLike
      }
    }
    const Ctor = mod.SystemAudioBuffer ?? mod.default?.SystemAudioBuffer
    if (!Ctor) {
      throw new Error('SystemAudioBuffer export missing')
    }
    buffer = new Ctor({ retentionSeconds: 120 })
    return buffer
  } catch (error) {
    loadError =
      error instanceof Error ? error.message : 'Failed to load system audio capture module'
    throw new Error(loadError)
  }
}

export async function startAudioCapture(): Promise<AudioCaptureStatus> {
  if (process.platform !== 'win32') {
    return { running: false, filledMs: 0, error: 'Meeting audio capture is Windows-only for now.' }
  }
  const capture = await loadBuffer()
  capture.start()
  return audioStatus()
}

export function stopAudioCapture(): AudioCaptureStatus {
  try {
    buffer?.stop()
  } catch {
    // already stopped
  }
  return audioStatus()
}

export function audioStatus(): AudioCaptureStatus {
  if (!buffer) {
    return { running: false, filledMs: 0, error: loadError }
  }
  try {
    const status = buffer.status() as {
      filledMs?: number
      state?: string
      running?: boolean
      error?: string
    }
    const running = status.state === 'running' || Boolean(status.running)
    return {
      running,
      filledMs: Number(status.filledMs ?? 0),
      error: status.error
    }
  } catch (error) {
    return {
      running: false,
      filledMs: 0,
      error: error instanceof Error ? error.message : 'Audio status failed'
    }
  }
}

/** Read the most recent `ms` of captured system audio as PCM bytes (implementation-defined encoding). */
export function readRecentAudio(ms: number): Uint8Array {
  if (!buffer) {
    return new Uint8Array()
  }
  const status = buffer.status()
  const filled = Number(status.filledMs ?? 0)
  if (filled <= 0) {
    return new Uint8Array()
  }
  const end = filled
  const start = Math.max(0, end - ms)
  const raw = buffer.read(start, end)
  return raw instanceof Uint8Array ? raw : new Uint8Array(raw)
}

export function pcm16FromWavOrPcm(bytes: Uint8Array): Int16Array {
  if (
    bytes.length >= 44 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46
  ) {
    // WAV: skip 44-byte header when present
    const data = bytes.subarray(44)
    return new Int16Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 2))
  }
  return new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2))
}

export function float32FromPcm16(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; i += 1) {
    out[i] = pcm[i] / 32768
  }
  return out
}

export function writeWavPcm16(pcm: Int16Array, sampleRate = 16_000): Buffer {
  const dataSize = pcm.length * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < pcm.length; i += 1) {
    buffer.writeInt16LE(pcm[i], 44 + i * 2)
  }
  return buffer
}
