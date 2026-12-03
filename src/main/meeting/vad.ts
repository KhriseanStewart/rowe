export type VadDecision = {
  speech: boolean
  rms: number
  /** True on the frame where speech just started. */
  started: boolean
  /** True on the frame where speech just ended (hangover exhausted). */
  ended: boolean
}

export type VadState = {
  inSpeech: boolean
  hangover: number
  speechFrames: number
}

const DEFAULT_THRESHOLD = 0.012
const HANGOVER_FRAMES = 8
const MIN_SPEECH_FRAMES = 2

export function createVadState(): VadState {
  return { inSpeech: false, hangover: 0, speechFrames: 0 }
}

/** Frame RMS for PCM16 mono. */
export function frameRms(pcm: Int16Array, start = 0, length = pcm.length): number {
  const end = Math.min(pcm.length, start + length)
  if (end <= start) {
    return 0
  }
  let sum = 0
  for (let i = start; i < end; i += 1) {
    const n = pcm[i] / 32768
    sum += n * n
  }
  return Math.sqrt(sum / (end - start))
}

/**
 * MeetMind/ghst-style energy VAD with hangover so short gaps don't split utterances,
 * and brief spikes don't count as speech.
 */
export function updateVad(
  state: VadState,
  pcm: Int16Array,
  threshold = DEFAULT_THRESHOLD
): VadDecision {
  const rms = frameRms(pcm)
  const hot = rms >= threshold
  let started = false
  let ended = false

  if (hot) {
    state.speechFrames += 1
    state.hangover = HANGOVER_FRAMES
    if (!state.inSpeech && state.speechFrames >= MIN_SPEECH_FRAMES) {
      state.inSpeech = true
      started = true
    }
  } else if (state.inSpeech) {
    state.hangover -= 1
    if (state.hangover <= 0) {
      state.inSpeech = false
      state.speechFrames = 0
      ended = true
    }
  } else {
    state.speechFrames = 0
    state.hangover = 0
  }

  return { speech: state.inSpeech, rms, started, ended }
}

/** True when the buffer looks like speech (for one-shot chunk gating). */
export function hasSpeech(pcm: Int16Array, threshold = DEFAULT_THRESHOLD): boolean {
  if (pcm.length < 800) {
    return false
  }
  // Require enough energetic frames so clicks/noise don't pass.
  const frame = 320 // 20ms @ 16kHz
  let hot = 0
  let total = 0
  for (let i = 0; i + frame <= pcm.length; i += frame) {
    total += 1
    if (frameRms(pcm, i, frame) >= threshold) {
      hot += 1
    }
  }
  if (total === 0) {
    return frameRms(pcm) >= threshold
  }
  return hot / total >= 0.18
}
