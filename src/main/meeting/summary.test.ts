import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { buildMeetingSummaryPrompt } from './summary'

describe('meeting summary prompt', () => {
  test('asks for overview decisions actions and open questions', () => {
    const prompt = buildMeetingSummaryPrompt(
      {
        id: 'meeting-1',
        title: 'Launch sync',
        startedAt: 1,
        endedAt: 2,
        lineCount: 2,
        preview: '',
        path: '',
        lines: [
          { id: '1', text: 'Can we ship Friday?', at: 1, speaker: 'them' },
          { id: '2', text: 'Yes if QA finishes.', at: 2, speaker: 'you' }
        ],
        files: [],
        answers: [
          {
            question: 'Can we ship Friday?',
            answer: 'Yes if QA finishes.',
            at: 3
          }
        ]
      },
      'Nathanael'
    )

    assert.match(prompt, /Overview/)
    assert.match(prompt, /action items/i)
    assert.match(prompt, /Them: Can we ship Friday\?/)
    assert.match(prompt, /Nathanael: Yes if QA finishes\./)
    assert.match(prompt, /Spoken answers/)
    assert.equal(prompt.includes('paste into Zoom'), false)
  })
})
