const SAMPLE_RATE = 16_000
const RING_SECONDS = 45
const RING_SAMPLES = SAMPLE_RATE * RING_SECONDS

let ring = new Int16Array(RING_SAMPLES)
let writePos = 0
let totalSamples = 0
let receiving = false

export function startMicBuffer(): void {
  ring = new Int16Array(RING_SAMPLES)
  writePos = 0
  totalSamples = 0
  receiving = true
}

export function stopMicBuffer(): void {
  receiving = false
  writePos = 0
  totalSamples = 0
}

export function isMicReceiving(): boolean {
  return receiving
}

/** Push mono PCM16 samples from the meeting window mic capture. */
export function pushMicPcm16(samples: ArrayLike<number>): void {
  if (!receiving || !samples.length) {
    return
  }
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i]
    ring[writePos] = value > 32767 ? 32767 : value < -32768 ? -32768 : value | 0
    writePos = (writePos + 1) % RING_SAMPLES
    totalSamples += 1
  }
}

export function micFilledMs(): number {
  return Math.min(RING_SECONDS * 1000, Math.floor((totalSamples / SAMPLE_RATE) * 1000))
}

/** Read the most recent `ms` of mic audio as PCM16 mono. */
export function readRecentMic(ms: number): Int16Array {
  const want = Math.min(RING_SAMPLES, Math.max(0, Math.floor((ms / 1000) * SAMPLE_RATE)))
  const available = Math.min(RING_SAMPLES, totalSamples)
  const count = Math.min(want, available)
  if (count <= 0) {
    return new Int16Array()
  }
  const out = new Int16Array(count)
  let readPos = (writePos - count + RING_SAMPLES) % RING_SAMPLES
  for (let i = 0; i < count; i += 1) {
    out[i] = ring[readPos]
    readPos = (readPos + 1) % RING_SAMPLES
  }
  return out
}

export { hasSpeech as hasVoiceActivity } from './vad'

export function micSampleRate(): number {
  return SAMPLE_RATE
}
