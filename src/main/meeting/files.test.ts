import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { buildMeetingFileContext } from './files'

describe('buildMeetingFileContext', () => {
  test('inlines small text files and skips non-text by extension', () => {
    const dir = join(tmpdir(), `rowe-meeting-files-${Date.now()}`)
    mkdirSync(dir, { recursive: true })
    const notes = join(dir, 'notes.md')
    writeFileSync(notes, 'Ship Q3 growth story.')
    const bin = join(dir, 'slide.png')
    writeFileSync(bin, Buffer.alloc(100, 1))

    const context = buildMeetingFileContext([notes, bin])
    assert.match(context, /Ship Q3 growth story/)
    assert.match(context, /notes\.md/)
    assert.match(context, /not inlined/)

    rmSync(dir, { recursive: true, force: true })
  })
})
