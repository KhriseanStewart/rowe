import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  appendFinalLine,
  cleanTranscriptText,
  isUsableTranscript,
  mergeTranscriptWindow,
  recentTranscriptText,
  speakerLabel
} from './transcript'
import { buildMeetingPrompt, looksLikeQuestion, pickMeetingQuestion } from './prompt'

describe('transcript cleaning', () => {
  test('rejects Whisper hallucinations and silence', () => {
    assert.equal(isUsableTranscript('Thanks for watching!'), false)
    assert.equal(isUsableTranscript('[BLANK_AUDIO]'), false)
    assert.equal(isUsableTranscript('...'), false)
    assert.equal(isUsableTranscript('What is the largest desert?'), true)
  })

  test('merges overlapping windows', () => {
    assert.equal(
      mergeTranscriptWindow('What is the largest', 'largest desert in the world'),
      'What is the largest desert in the world'
    )
    assert.equal(cleanTranscriptText('  hello   world  '), 'hello world')
  })

  test('appends unique finals and recent text', () => {
    let lines = appendFinalLine([], 'Hello there')
    lines = appendFinalLine(lines, 'Hello there')
    lines = appendFinalLine(lines, 'How are you?')
    assert.equal(lines.length, 2)
    assert.match(recentTranscriptText(lines), /How are you\?/)
  })

  test('labels your mic lines with profile name when provided', () => {
    assert.equal(speakerLabel('you'), 'You')
    assert.equal(speakerLabel('you', 'Nathanael'), 'Nathanael')
    assert.equal(speakerLabel('them', 'Nathanael'), 'Them')
    const lines = appendFinalLine([], 'Checking in', Date.now(), 'you')
    assert.match(recentTranscriptText(lines, 4000, 'Nathanael'), /^Nathanael: Checking in/)
  })
})

describe('meeting prompt', () => {
  test('asks for a speakable answer with screen and files', () => {
    const lines = appendFinalLine([], 'What is our Q3 number?', Date.now(), 'them')
    const prompt = buildMeetingPrompt({
      question: 'What is our Q3 number?',
      lines,
      screenApp: 'Chrome',
      screenTitle: 'Dashboard',
      screenText: 'Q3 revenue 4.2M',
      fileContext: 'Talking points: emphasize growth.',
      selfName: 'Nathanael'
    })
    assert.match(prompt, /speak out loud/)
    assert.match(prompt, /Them/)
    assert.match(prompt, /Nathanael/)
    assert.match(prompt, /Q3 revenue 4\.2M/)
    assert.match(prompt, /Talking points/)
    assert.equal(prompt.includes('paste into Zoom'), false)
  })

  test('picks Them questions over You lines', () => {
    let lines = appendFinalLine([], 'We shipped last week.', Date.now(), 'you')
    lines = appendFinalLine(lines, 'What is the timeline?', Date.now(), 'them')
    assert.equal(pickMeetingQuestion(lines), 'What is the timeline?')
    assert.equal(pickMeetingQuestion(lines, lines[0].id), 'We shipped last week.')
  })

  test('detects questions without a question mark', () => {
    assert.equal(looksLikeQuestion('What is the timeline'), true)
    assert.equal(looksLikeQuestion('got it'), false)
  })
})
