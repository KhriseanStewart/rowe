import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { buildWhisperDecodeOptions, buildWhisperPrompt } from './whisper-prompt'

describe('whisper accent prompt', () => {
  test('biases mic transcription toward Jamaican English', () => {
    const prompt = buildWhisperPrompt({
      speaker: 'you',
      selfName: 'Nathanael',
      recentLines: [{ speaker: 'you', text: 'We can ship Friday if QA is done.' }]
    })
    assert.match(prompt, /Jamaican/)
    assert.match(prompt, /Caribbean English/)
    assert.match(prompt, /Nathanael: We can ship Friday/)
    assert.equal(prompt.includes('translate or paraphrase'), true)
    assert.ok(prompt.length <= 700)
  })

  test('keeps them-lines on plain English without accent bias', () => {
    const prompt = buildWhisperPrompt({ speaker: 'them', selfName: 'Nathanael' })
    assert.match(prompt, /meeting audio/)
    assert.equal(prompt.includes('Jamaican'), false)
  })

  test('forces English decode without translate', () => {
    const opts = buildWhisperDecodeOptions('Caribbean English speaker')
    assert.equal(opts.language, 'en')
    assert.equal(opts.translate, false)
    assert.equal(opts.temperature, 0)
    assert.equal(opts.beam_size, 5)
    assert.match(opts.prompt, /Caribbean/)
  })
})
