import type { TranscriptSpeaker } from './transcript'

export type TranscribeJob = {
  source: TranscriptSpeaker
  kind: 'partial' | 'final'
  segmentId: number
  pcm: Int16Array
}

/**
 * Serializes Whisper work (one transcription at a time) with these rules:
 * - Final segments always run, in arrival order, and are never dropped.
 * - Partials only run when no final is waiting; only the newest partial per source is
 *   kept, so a slow model skips intermediate snapshots instead of falling behind.
 * - A partial whose segment has already been finalized is discarded, including a
 *   result that comes back after its final was queued.
 */
export class TranscribeQueue {
  private finals: TranscribeJob[] = []
  private partials = new Map<TranscriptSpeaker, TranscribeJob>()
  private finalized = new Set<string>()
  private running = false
  private idleWaiters: Array<() => void> = []
  private generation = 0

  constructor(
    private readonly run: (job: TranscribeJob) => Promise<string>,
    private readonly onResult: (job: TranscribeJob, text: string) => void,
    private readonly onError: (job: TranscribeJob, error: unknown) => void = () => undefined
  ) {}

  enqueue(job: TranscribeJob): void {
    const key = segmentKey(job)
    if (job.kind === 'final') {
      this.finalized.add(key)
      const pending = this.partials.get(job.source)
      if (pending && pending.segmentId <= job.segmentId) this.partials.delete(job.source)
      this.finals.push(job)
    } else {
      if (this.finalized.has(key)) return
      this.partials.set(job.source, job)
    }
    void this.pump()
  }

  /** Jobs not yet started (finals + partials). */
  get pendingCount(): number {
    return this.finals.length + this.partials.size
  }

  get busy(): boolean {
    return this.running
  }

  /** Resolves once every queued job has finished, or after `timeoutMs`. */
  drain(timeoutMs = 15_000): Promise<void> {
    if (!this.running && this.pendingCount === 0) return Promise.resolve()
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, timeoutMs)
      this.idleWaiters.push(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  /** Drop all pending work and ignore results of anything in flight. */
  clear(): void {
    this.generation += 1
    this.finals = []
    this.partials.clear()
    this.finalized.clear()
  }

  private takeNext(): TranscribeJob | undefined {
    const final = this.finals.shift()
    if (final) return final
    for (const [source, job] of this.partials) {
      this.partials.delete(source)
      return job
    }
    return undefined
  }

  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      for (let job = this.takeNext(); job; job = this.takeNext()) {
        const generation = this.generation
        let text = ''
        try {
          text = await this.run(job)
        } catch (error) {
          if (generation === this.generation) this.onError(job, error)
          continue
        }
        if (generation !== this.generation) continue
        if (job.kind === 'partial' && this.finalized.has(segmentKey(job))) continue
        this.onResult(job, text)
      }
    } finally {
      this.running = false
      const waiters = this.idleWaiters
      this.idleWaiters = []
      for (const wake of waiters) wake()
    }
  }
}

function segmentKey(job: Pick<TranscribeJob, 'source' | 'segmentId'>): string {
  return `${job.source}:${job.segmentId}`
}
