import { frameRms } from './vad'

/**
 * Cuts a continuous PCM16 mono stream into speech segments at natural pauses.
 *
 * Replaces fixed overlapping windows: every sample of speech lands in exactly one
 * `final` segment (so nothing is transcribed twice or skipped), and while someone is
 * still talking the segmenter periodically emits a `partial` snapshot of the segment
 * so far, for a live "typing" line.
 */
export type SegmenterOptions = {
  sampleRate: number
  /** Analysis frame length. */
  frameMs: number
  /** Frame RMS (0..1) at or above this counts as voiced. */
  threshold: number
  /** Consecutive voiced frames needed to start a segment (filters clicks). */
  startFrames: number
  /** Silence that ends a segment. */
  endSilenceMs: number
  /** Force a cut so long monologues still produce text. */
  maxSegmentMs: number
  /** Audio kept from just before speech starts, so first syllables aren't clipped. */
  preRollMs: number
  /** Trailing silence kept on a final segment. */
  tailMs: number
  /** Drop segments with less voiced audio than this (coughs, clicks). */
  minVoicedMs: number
  /** Emit a partial at most this often while speech continues. */
  partialEveryMs: number
  /** Don't emit partials until the segment is at least this long. */
  minPartialMs: number
}

export const DEFAULT_SEGMENTER_OPTIONS: SegmenterOptions = {
  sampleRate: 16_000,
  frameMs: 20,
  threshold: 0.012,
  startFrames: 3,
  endSilenceMs: 700,
  maxSegmentMs: 15_000,
  preRollMs: 300,
  tailMs: 200,
  minVoicedMs: 250,
  partialEveryMs: 1_500,
  minPartialMs: 1_000
}

export type SegmentEvent =
  | { type: 'partial'; segmentId: number; pcm: Int16Array }
  | { type: 'final'; segmentId: number; pcm: Int16Array }

export class SpeechSegmenter {
  private readonly opts: SegmenterOptions
  private readonly frameSamples: number
  private carry = new Int16Array(0)
  private preRoll: Int16Array[] = []
  private pending: Int16Array[] = [] // voiced-run frames before a segment starts
  private segment: Int16Array[] = []
  private segmentFrames = 0
  private voicedFrames = 0
  private silenceFrames = 0
  private inSpeech = false
  private lastPartialFrames = 0
  private nextId = 1
  private currentId = 0

  constructor(options: Partial<SegmenterOptions> = {}) {
    this.opts = { ...DEFAULT_SEGMENTER_OPTIONS, ...options }
    this.frameSamples = Math.round((this.opts.sampleRate * this.opts.frameMs) / 1000)
  }

  private ms(frames: number): number {
    return frames * this.opts.frameMs
  }

  private frames(ms: number): number {
    return Math.max(1, Math.round(ms / this.opts.frameMs))
  }

  /** Feed more audio; returns any segment events it completed. */
  push(samples: ArrayLike<number>): SegmentEvent[] {
    const events: SegmentEvent[] = []
    if (!samples.length) return events

    const merged = new Int16Array(this.carry.length + samples.length)
    merged.set(this.carry, 0)
    for (let i = 0; i < samples.length; i += 1) {
      const v = samples[i]
      merged[this.carry.length + i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v | 0
    }

    let offset = 0
    while (offset + this.frameSamples <= merged.length) {
      const frame = merged.slice(offset, offset + this.frameSamples)
      offset += this.frameSamples
      this.processFrame(frame, events)
    }
    this.carry = merged.slice(offset)
    return events
  }

  /** End of stream: emit whatever speech is in progress as a final segment. */
  flush(): SegmentEvent[] {
    const events: SegmentEvent[] = []
    if (this.inSpeech) this.finish(events, false)
    this.resetIdle()
    this.carry = new Int16Array(0)
    return events
  }

  get speaking(): boolean {
    return this.inSpeech
  }

  private processFrame(frame: Int16Array, events: SegmentEvent[]): void {
    const voiced = frameRms(frame) >= this.opts.threshold

    if (!this.inSpeech) {
      if (voiced) {
        this.pending.push(frame)
        if (this.pending.length >= this.opts.startFrames) this.start()
      } else {
        // A voiced run too short to start a segment becomes ordinary pre-roll.
        for (const f of this.pending) this.pushPreRoll(f)
        this.pending = []
        this.pushPreRoll(frame)
      }
      return
    }

    this.segment.push(frame)
    this.segmentFrames += 1
    if (voiced) {
      this.voicedFrames += 1
      this.silenceFrames = 0
    } else {
      this.silenceFrames += 1
    }

    if (this.silenceFrames >= this.frames(this.opts.endSilenceMs)) {
      this.finish(events, true)
      this.resetIdle()
      return
    }

    if (this.ms(this.segmentFrames) >= this.opts.maxSegmentMs) {
      // Long monologue: cut here and keep going in a fresh segment.
      this.finish(events, false)
      this.currentId = this.nextId++
      this.segment = []
      this.segmentFrames = 0
      this.voicedFrames = 0
      this.silenceFrames = 0
      this.lastPartialFrames = 0
      return
    }

    if (
      this.ms(this.segmentFrames) >= this.opts.minPartialMs &&
      this.ms(this.segmentFrames - this.lastPartialFrames) >= this.opts.partialEveryMs &&
      this.ms(this.voicedFrames) >= this.opts.minVoicedMs
    ) {
      this.lastPartialFrames = this.segmentFrames
      events.push({ type: 'partial', segmentId: this.currentId, pcm: concat(this.segment) })
    }
  }

  private start(): void {
    this.inSpeech = true
    this.currentId = this.nextId++
    this.segment = [...this.preRoll, ...this.pending]
    this.segmentFrames = this.segment.length
    this.voicedFrames = this.pending.length
    this.silenceFrames = 0
    this.lastPartialFrames = 0
    this.preRoll = []
    this.pending = []
  }

  private finish(events: SegmentEvent[], endedOnSilence: boolean): void {
    let frames = this.segment
    if (endedOnSilence) {
      const keepTail = this.frames(this.opts.tailMs)
      const drop = Math.max(0, this.silenceFrames - keepTail)
      frames = frames.slice(0, frames.length - drop)
    }
    if (this.ms(this.voicedFrames) >= this.opts.minVoicedMs && frames.length) {
      events.push({ type: 'final', segmentId: this.currentId, pcm: concat(frames) })
    }
  }

  private resetIdle(): void {
    this.inSpeech = false
    this.segment = []
    this.segmentFrames = 0
    this.voicedFrames = 0
    this.silenceFrames = 0
    this.lastPartialFrames = 0
    this.pending = []
    this.preRoll = []
  }

  private pushPreRoll(frame: Int16Array): void {
    this.preRoll.push(frame)
    const max = this.frames(this.opts.preRollMs)
    if (this.preRoll.length > max) this.preRoll.splice(0, this.preRoll.length - max)
  }
}

function concat(frames: Int16Array[]): Int16Array {
  let total = 0
  for (const f of frames) total += f.length
  const out = new Int16Array(total)
  let at = 0
  for (const f of frames) {
    out.set(f, at)
    at += f.length
  }
  return out
}
