import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { SpeechSegmenter, type SegmentEvent } from './segmenter'
import { TranscribeQueue, type TranscribeJob } from './transcribe-queue'

const RATE = 16_000

function tone(ms: number, amplitude = 6000): Int16Array {
  const n = Math.round((RATE * ms) / 1000)
  const out = new Int16Array(n)
  for (let i = 0; i < n; i += 1)
    out[i] = Math.round(amplitude * Math.sin((2 * Math.PI * 220 * i) / RATE))
  return out
}

function silence(ms: number): Int16Array {
  return new Int16Array(Math.round((RATE * ms) / 1000))
}

/** Feed audio in small chunks, like the live capture does. */
function feed(seg: SpeechSegmenter, ...parts: Int16Array[]): SegmentEvent[] {
  const events: SegmentEvent[] = []
  for (const part of parts) {
    for (let i = 0; i < part.length; i += 1600) events.push(...seg.push(part.subarray(i, i + 1600)))
  }
  return events
}

const finals = (events: SegmentEvent[]): SegmentEvent[] => events.filter((e) => e.type === 'final')
const ms = (pcm: Int16Array): number => (pcm.length / RATE) * 1000

describe('SpeechSegmenter', () => {
  test('silence alone produces nothing', () => {
    const seg = new SpeechSegmenter()
    assert.deepEqual(feed(seg, silence(5000)), [])
    assert.deepEqual(seg.flush(), [])
  })

  test('one utterance ending in a pause becomes exactly one final segment', () => {
    const seg = new SpeechSegmenter()
    const events = feed(seg, silence(1000), tone(2000), silence(1500))
    const f = finals(events)
    assert.equal(f.length, 1)
    // speech (2000) + pre-roll (<=300) + kept tail (200); no long silence carried along
    assert.ok(ms(f[0].pcm) >= 2000 && ms(f[0].pcm) <= 2600, `got ${ms(f[0].pcm)}ms`)
  })

  test('two utterances separated by a pause become two segments with no overlap', () => {
    const seg = new SpeechSegmenter()
    const f = finals(feed(seg, tone(1500), silence(1000), tone(1200), silence(1000)))
    assert.equal(f.length, 2)
    assert.notEqual(f[0].segmentId, f[1].segmentId)
    const total = ms(f[0].pcm) + ms(f[1].pcm)
    assert.ok(total < 1500 + 1200 + 2 * 500, `segments overlap or carry silence: ${total}ms`)
  })

  test('a short gap inside a sentence does not split it', () => {
    const seg = new SpeechSegmenter()
    const f = finals(feed(seg, tone(1000), silence(300), tone(1000), silence(1000)))
    assert.equal(f.length, 1)
  })

  test('long monologue is force-cut at maxSegmentMs without losing audio', () => {
    const seg = new SpeechSegmenter({ maxSegmentMs: 5000 })
    const f = finals(feed(seg, tone(12_000), silence(1000)))
    assert.equal(f.length, 3)
    const total = f.reduce((sum, e) => sum + ms(e.pcm), 0)
    assert.ok(total >= 12_000, `lost audio: ${total}ms of 12000ms`)
  })

  test('clicks shorter than the start threshold are ignored', () => {
    const seg = new SpeechSegmenter()
    const events = feed(seg, silence(500), tone(40), silence(500), tone(20), silence(2000))
    assert.deepEqual(events, [])
  })

  test('emits periodic partials while speech continues, then a final', () => {
    const seg = new SpeechSegmenter()
    const events = feed(seg, tone(4200), silence(1000))
    const partials = events.filter((e) => e.type === 'partial')
    assert.ok(partials.length >= 2, `expected partials, got ${partials.length}`)
    assert.ok(partials.every((p) => p.segmentId === finals(events)[0].segmentId))
    assert.equal(events[events.length - 1].type, 'final')
  })

  test('flush emits in-progress speech as a final', () => {
    const seg = new SpeechSegmenter()
    assert.equal(finals(feed(seg, tone(1500))).length, 0)
    const flushed = seg.flush()
    assert.equal(flushed.length, 1)
    assert.equal(flushed[0].type, 'final')
  })
})

function job(
  source: TranscribeJob['source'],
  kind: TranscribeJob['kind'],
  segmentId: number
): TranscribeJob {
  return { source, kind, segmentId, pcm: new Int16Array(1) }
}

describe('TranscribeQueue', () => {
  test('runs finals in order before any partial, never dropping finals', async () => {
    const order: string[] = []
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const q = new TranscribeQueue(
      async (j) => {
        if (order.length === 0) await gate
        return `${j.source}-${j.kind}-${j.segmentId}`
      },
      (_j, text) => order.push(text)
    )
    q.enqueue(job('them', 'final', 1)) // starts running, blocked on gate
    q.enqueue(job('you', 'partial', 4)) // queued before the finals below, still runs last
    q.enqueue(job('them', 'final', 2))
    q.enqueue(job('you', 'final', 3))
    release()
    await q.drain()
    assert.deepEqual(order, ['them-final-1', 'them-final-2', 'you-final-3', 'you-partial-4'])
  })

  test('a final drops an older pending partial from the same source', async () => {
    const seen: string[] = []
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const q = new TranscribeQueue(
      async (j) => {
        if (seen.length === 0 && j.source === 'them') await gate
        return `${j.source}-${j.kind}-${j.segmentId}`
      },
      (_j, text) => seen.push(text)
    )
    q.enqueue(job('them', 'final', 1)) // blocks
    q.enqueue(job('you', 'partial', 1))
    q.enqueue(job('you', 'final', 2)) // supersedes the older you partial
    release()
    await q.drain()
    assert.deepEqual(seen, ['them-final-1', 'you-final-2'])
  })

  test('keeps only the newest partial per source', async () => {
    const seen: string[] = []
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const q = new TranscribeQueue(
      async (j) => {
        if (seen.length === 0 && j.segmentId === 0) await gate
        return `${j.kind}-${j.segmentId}`
      },
      (_j, text) => seen.push(text)
    )
    q.enqueue(job('them', 'final', 0))
    q.enqueue(job('you', 'partial', 5))
    q.enqueue(job('you', 'partial', 6))
    q.enqueue(job('you', 'partial', 7))
    release()
    await q.drain()
    assert.deepEqual(seen, ['final-0', 'partial-7'])
  })

  test('discards a partial result that returns after its segment was finalized', async () => {
    const seen: string[] = []
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const q = new TranscribeQueue(
      async (j) => {
        if (j.kind === 'partial') await gate
        return `${j.kind}-${j.segmentId}`
      },
      (_j, text) => seen.push(text)
    )
    q.enqueue(job('them', 'partial', 4)) // in flight
    q.enqueue(job('them', 'final', 4)) // finalizes segment 4 while partial runs
    release()
    await q.drain()
    assert.deepEqual(seen, ['final-4'])
  })

  test('a failing job does not stop the queue', async () => {
    const seen: string[] = []
    const errors: number[] = []
    const q = new TranscribeQueue(
      async (j) => {
        if (j.segmentId === 1) throw new Error('boom')
        return String(j.segmentId)
      },
      (_j, text) => seen.push(text),
      (j) => errors.push(j.segmentId)
    )
    q.enqueue(job('them', 'final', 1))
    q.enqueue(job('them', 'final', 2))
    await q.drain()
    assert.deepEqual(errors, [1])
    assert.deepEqual(seen, ['2'])
  })
})
