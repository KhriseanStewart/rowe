import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

describe('meeting note file shape', () => {
  test('round-trips transcript and answers JSON', () => {
    const dir = join(tmpdir(), `rowe-meeting-json-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    const path = join(dir, 'meeting-1.json')
    const payload = {
      id: 'meeting-1',
      title: 'Nov test',
      startedAt: 1,
      endedAt: 2,
      lines: [{ id: 't1', text: 'What is Q3?', at: 1, speaker: 'them' }],
      files: [],
      answers: [{ question: 'What is Q3?', answer: 'Four point two million.', at: 3 }]
    }
    writeFileSync(path, JSON.stringify(payload))
    const loaded = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(loaded.lines[0].speaker, 'them')
    assert.match(loaded.answers[0].answer, /million/)
    rmSync(dir, { recursive: true, force: true })
  })
})
