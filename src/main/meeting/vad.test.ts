import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createVadState, hasSpeech, updateVad } from './vad'
import {
  pushMicPcm16,
  readRecentMic,
  startMicBuffer,
  stopMicBuffer,
  hasVoiceActivity
} from './mic-buffer'

function tone(samples: number, amp = 12000): Int16Array {
  const out = new Int16Array(samples)
  for (let i = 0; i < samples; i += 1) {
    out[i] = Math.sin((2 * Math.PI * 440 * i) / 16000) * amp
  }
  return out
}

describe('frame VAD', () => {
  test('requires sustained energy then hangover before end', () => {
    const state = createVadState()
    const quiet = new Int16Array(320)
    const loud = tone(320)

    assert.equal(updateVad(state, loud).started, false) // first hot frame only
    const second = updateVad(state, loud)
    assert.equal(second.started, true)
    assert.equal(second.speech, true)

    for (let i = 0; i < 7; i += 1) {
      assert.equal(updateVad(state, quiet).ended, false)
      assert.equal(state.inSpeech, true)
    }
    assert.equal(updateVad(state, quiet).ended, true)
    assert.equal(state.inSpeech, false)
  })

  test('hasSpeech rejects mostly-silent buffers', () => {
    assert.equal(hasSpeech(new Int16Array(3200)), false)
    assert.equal(hasSpeech(tone(3200)), true)
  })
})

describe('mic buffer + VAD', () => {
  test('stores recent samples and detects voice vs silence', () => {
    startMicBuffer()
    pushMicPcm16(new Int16Array(1600))
    assert.equal(hasVoiceActivity(readRecentMic(1000)), false)
    pushMicPcm16(tone(1600))
    assert.equal(hasVoiceActivity(readRecentMic(200)), true)
    stopMicBuffer()
  })
})
