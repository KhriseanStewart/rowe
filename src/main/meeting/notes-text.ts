import type { TranscriptLine } from './transcript'
import { speakerLabel } from './transcript'

export type MeetingNoteTextInput = {
  title: string
  startedAt: number
  endedAt: number
  lines: TranscriptLine[]
  files?: string[]
  answers?: Array<{ question: string; answer: string; at: number }>
  summary?: string
  selfName?: string
}

/** Format one meeting as plain text for export / reading. */
export function formatMeetingNoteText(input: MeetingNoteTextInput): string {
  const selfName = input.selfName?.trim() || 'You'
  const started = new Date(input.startedAt).toLocaleString()
  const ended = new Date(input.endedAt).toLocaleString()
  const parts: string[] = [
    input.title.trim() || 'Meeting',
    `Started: ${started}`,
    `Ended: ${ended}`,
    ''
  ]

  if (input.summary?.trim()) {
    parts.push('Summary', input.summary.trim(), '')
  }

  parts.push('Transcript')
  if (!input.lines.length) {
    parts.push('(no transcript)')
  } else {
    for (const line of input.lines) {
      const label = speakerLabel(line.speaker, selfName)
      parts.push(label ? `${label}: ${line.text}` : line.text)
    }
  }

  if (input.answers?.length) {
    parts.push('', 'Answers')
    for (const item of input.answers) {
      parts.push(`Q: ${item.question}`)
      parts.push(`A: ${item.answer}`)
      parts.push('')
    }
  }

  if (input.files?.length) {
    parts.push('Context files')
    for (const file of input.files) {
      parts.push(`- ${file}`)
    }
    parts.push('')
  }

  return (
    parts
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim() + '\n'
  )
}

/** Join many meetings into one exportable .txt body. */
export function formatAllMeetingNotesText(
  notes: MeetingNoteTextInput[],
  selfName?: string
): string {
  if (!notes.length) {
    return 'No meeting notes yet.\n'
  }
  const blocks = notes.map((note, index) => {
    const body = formatMeetingNoteText({ ...note, selfName: note.selfName || selfName })
    const divider = `===== Meeting ${index + 1} =====`
    return `${divider}\n${body}`
  })
  return `${blocks.join('\n')}\nTotal meetings: ${notes.length}\n`
}
