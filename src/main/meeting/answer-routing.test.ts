import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildMeetingMessages,
  buildMeetingPrompt,
  latestThemQuestion,
  looksLikeCodeQuestion,
  pickMeetingEngine
} from './prompt'

describe('looksLikeCodeQuestion', () => {
  test('flags code-related questions', () => {
    for (const q of [
      'Why does this function throw an exception?',
      'Can you explain the stack trace from yesterday?',
      'What does session.ts do?',
      'How would you refactor the API endpoint?',
      'Is the SQL query using an index?'
    ]) {
      assert.equal(looksLikeCodeQuestion(q), true, q)
    }
  })

  test('leaves ordinary meeting questions alone', () => {
    for (const q of [
      'How was your weekend?',
      'Can you walk me through the timeline for the launch?',
      'What would you do differently next quarter?',
      'Who owns the customer follow-up?'
    ]) {
      assert.equal(looksLikeCodeQuestion(q), false, q)
    }
  })
})

describe('pickMeetingEngine', () => {
  const base = {
    codeQuestion: false,
    cursorConnected: true,
    gatewayConfigured: true,
    systemAiSelected: false
  }

  test('general questions use the fast direct model even when Cursor is connected', () => {
    assert.equal(pickMeetingEngine(base), 'fast')
  })

  test('code questions prefer Cursor', () => {
    assert.equal(pickMeetingEngine({ ...base, codeQuestion: true }), 'cursor')
  })

  test('code questions use System AI when Cursor is missing and it is selected', () => {
    assert.equal(
      pickMeetingEngine({
        ...base,
        codeQuestion: true,
        cursorConnected: false,
        systemAiSelected: true
      }),
      'system'
    )
  })

  test('code questions fall back to fast when nothing code-aware is set up', () => {
    assert.equal(pickMeetingEngine({ ...base, codeQuestion: true, cursorConnected: false }), 'fast')
  })

  test('Cursor is the fallback when no gateway is configured', () => {
    assert.equal(pickMeetingEngine({ ...base, gatewayConfigured: false }), 'cursor')
  })

  test('nothing configured gives no engine', () => {
    assert.equal(
      pickMeetingEngine({ ...base, gatewayConfigured: false, cursorConnected: false }),
      undefined
    )
  })
})

describe('buildMeetingMessages', () => {
  const input = {
    question: 'Can you walk me through the migration?',
    lines: [
      { id: '1', text: 'Can you walk me through the migration?', at: 1, speaker: 'them' as const }
    ],
    screenApp: 'Zoom',
    fileContext: 'notes.md: migration plan'
  }

  test('keeps instructions in system and meeting material in user', () => {
    const { system, user } = buildMeetingMessages(input)
    assert.match(system, /speak out loud/)
    assert.doesNotMatch(system, /migration/)
    assert.match(user, /Question to answer:\nCan you walk me through the migration\?/)
    assert.match(user, /Focused app: Zoom/)
    assert.match(user, /migration plan/)
  })

  test('the single-string prompt still contains both parts', () => {
    const prompt = buildMeetingPrompt(input)
    assert.match(prompt, /speak out loud/)
    assert.match(prompt, /Question to answer/)
  })
})

describe('latestThemQuestion', () => {
  test('ignores in-progress lines', () => {
    const lines = [
      { id: 'a', text: 'What is the plan?', at: 1, speaker: 'them' as const },
      { id: 'b', text: 'And how do we', at: 2, speaker: 'them' as const, partial: true }
    ]
    assert.equal(latestThemQuestion(lines, new Set())?.id, 'a')
  })
})
