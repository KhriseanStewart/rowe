import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { formatAllMeetingNotesText, formatMeetingNoteText } from './notes-text'

describe('meeting notes text export', () => {
  test('formats one meeting with speakers, answers, and summary', () => {
    const text = formatMeetingNoteText({
      title: 'Nov standup',
      startedAt: Date.parse('2026-11-17T15:00:00.000Z'),
      endedAt: Date.parse('2026-11-17T15:30:00.000Z'),
      selfName: 'Nathanael',
      summary: 'Team agreed Q3 was 4.2M and next step is the launch checklist.',
      lines: [
        { id: '1', text: 'What is our Q3 number?', at: 1, speaker: 'them' },
        { id: '2', text: 'Four point two million.', at: 2, speaker: 'you' }
      ],
      answers: [
        {
          question: 'What is our Q3 number?',
          answer: 'Four point two million.',
          at: 3
        }
      ],
      files: ['C:/notes/talking-points.md']
    })

    assert.match(text, /Nov standup/)
    assert.match(text, /Summary/)
    assert.match(text, /4\.2M/)
    assert.match(text, /Them: What is our Q3 number\?/)
    assert.match(text, /Nathanael: Four point two million\./)
    assert.match(text, /Q: What is our Q3 number\?/)
    assert.match(text, /talking-points\.md/)
    assert.equal(text.includes('{'), false)
  })

  test('exports all meetings as one txt body', () => {
    const text = formatAllMeetingNotesText([
      {
        title: 'One',
        startedAt: 1,
        endedAt: 2,
        lines: [{ id: 'a', text: 'Hello', at: 1, speaker: 'them' }]
      },
      {
        title: 'Two',
        startedAt: 3,
        endedAt: 4,
        lines: [{ id: 'b', text: 'World', at: 3, speaker: 'you' }],
        selfName: 'Nathanael'
      }
    ])

    assert.match(text, /===== Meeting 1 =====/)
    assert.match(text, /===== Meeting 2 =====/)
    assert.match(text, /Them: Hello/)
    assert.match(text, /Nathanael: World/)
    assert.match(text, /Total meetings: 2/)
  })

  test('empty export stays readable', () => {
    assert.equal(formatAllMeetingNotesText([]), 'No meeting notes yet.\n')
  })
})
