import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, unlinkSync } from 'fs'
import { join } from 'path'
import type { TranscriptLine } from './transcript'
import { recentTranscriptText } from './transcript'

export type MeetingNote = {
  id: string
  title: string
  startedAt: number
  endedAt: number
  lineCount: number
  preview: string
  path: string
}

export type MeetingNoteDetail = MeetingNote & {
  lines: TranscriptLine[]
  files: string[]
  answers: Array<{ question: string; answer: string; at: number }>
  summary?: string
}

type StoredMeeting = {
  id: string
  title: string
  startedAt: number
  endedAt: number
  lines: TranscriptLine[]
  files: string[]
  answers: Array<{ question: string; answer: string; at: number }>
  summary?: string
}

function notesDir(): string {
  const dir = join(app.getPath('userData'), 'meetings')
  mkdirSync(dir, { recursive: true })
  return dir
}

function notePath(id: string): string {
  return join(notesDir(), `${id}.json`)
}

export function createMeetingId(at = Date.now()): string {
  return `meeting-${at}`
}

export function defaultMeetingTitle(at = Date.now()): string {
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

export function saveMeetingNote(input: {
  id: string
  title?: string
  startedAt: number
  endedAt?: number
  lines: TranscriptLine[]
  files?: string[]
  answers?: Array<{ question: string; answer: string; at: number }>
  summary?: string
}): MeetingNote {
  const endedAt = input.endedAt ?? Date.now()
  const existing = getMeetingNote(input.id)
  const stored: StoredMeeting = {
    id: input.id,
    title: input.title?.trim() || existing?.title || defaultMeetingTitle(input.startedAt),
    startedAt: input.startedAt,
    endedAt,
    lines: input.lines,
    files: input.files ?? existing?.files ?? [],
    answers: input.answers ?? existing?.answers ?? [],
    summary: input.summary !== undefined ? input.summary : existing?.summary
  }
  const path = notePath(input.id)
  writeFileSync(path, JSON.stringify(stored, null, 2), 'utf8')
  return toNoteSummary(stored, path)
}

export function listMeetingNotes(): MeetingNote[] {
  const dir = notesDir()
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'))
  const notes: MeetingNote[] = []
  for (const name of files) {
    try {
      const path = join(dir, name)
      const stored = JSON.parse(readFileSync(path, 'utf8')) as StoredMeeting
      notes.push(toNoteSummary(stored, path))
    } catch {
      // skip corrupt
    }
  }
  return notes.sort((a, b) => b.startedAt - a.startedAt)
}

export function getMeetingNote(id: string): MeetingNoteDetail | undefined {
  const path = notePath(id)
  if (!existsSync(path)) {
    return undefined
  }
  try {
    const stored = JSON.parse(readFileSync(path, 'utf8')) as StoredMeeting
    return {
      ...toNoteSummary(stored, path),
      lines: stored.lines ?? [],
      files: stored.files ?? [],
      answers: stored.answers ?? [],
      summary: stored.summary
    }
  } catch {
    return undefined
  }
}

/** Persist a summary onto an existing meeting note. */
export function saveMeetingNoteSummary(id: string, summary: string): MeetingNoteDetail | undefined {
  const existing = getMeetingNote(id)
  if (!existing) {
    return undefined
  }
  saveMeetingNote({
    id: existing.id,
    title: existing.title,
    startedAt: existing.startedAt,
    endedAt: existing.endedAt,
    lines: existing.lines,
    files: existing.files,
    answers: existing.answers,
    summary: summary.trim()
  })
  return getMeetingNote(id)
}

/** Rank meetings by how many query words appear in transcript/title (MeetMind-style). */
export function searchMeetingNotes(query: string, limit = 20): MeetingNote[] {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 1)
  if (!terms.length) {
    return listMeetingNotes().slice(0, limit)
  }

  const scored = listMeetingNotes().map((note) => {
    const detail = getMeetingNote(note.id)
    const hay = [
      note.title,
      note.preview,
      detail?.summary || '',
      detail ? recentTranscriptText(detail.lines, 20_000) : '',
      ...(detail?.answers.flatMap((item) => [item.question, item.answer]) ?? [])
    ]
      .join('\n')
      .toLowerCase()
    let score = 0
    for (const term of terms) {
      if (hay.includes(term)) {
        score += 1
      }
    }
    return { note, score }
  })

  return scored
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || b.note.startedAt - a.note.startedAt)
    .slice(0, limit)
    .map((item) => item.note)
}

export function deleteMeetingNote(id: string): boolean {
  const path = notePath(id)
  if (!existsSync(path)) {
    return false
  }
  unlinkSync(path)
  return true
}

function toNoteSummary(stored: StoredMeeting, path: string): MeetingNote {
  const preview =
    (stored.summary || '').replace(/\s+/g, ' ').trim().slice(0, 180) ||
    recentTranscriptText(stored.lines ?? [], 180)
      .replace(/\s+/g, ' ')
      .trim() ||
    stored.answers?.[0]?.question ||
    'No transcript yet'
  return {
    id: stored.id,
    title: stored.title,
    startedAt: stored.startedAt,
    endedAt: stored.endedAt,
    lineCount: (stored.lines ?? []).length,
    preview,
    path
  }
}
