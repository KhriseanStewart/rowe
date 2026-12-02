export type TranscriptSpeaker = 'you' | 'them'

export type TranscriptLine = {
  id: string
  text: string
  at: number
  speaker?: TranscriptSpeaker
  partial?: boolean
}

const HALLUCINATION =
  /^(thanks?\s+for\s+watching|thank\s+you\s+for\s+watching|subscribe|please\s+subscribe|bye|you)[.!?]*$/i

/** Drop silence stubs and common Whisper hallucination phrases. */
export function cleanTranscriptText(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/^\[?\s*(BLANK_AUDIO|Silence|Music)\s*\]?$/i, '')
    .trim()
}

export function isUsableTranscript(text: string): boolean {
  const cleaned = cleanTranscriptText(text)
  if (cleaned.length < 2) {
    return false
  }
  if (HALLUCINATION.test(cleaned)) {
    return false
  }
  // Near-empty punctuation-only
  if (!/[A-Za-z0-9]/.test(cleaned)) {
    return false
  }
  return true
}

/** Merge overlapping Whisper windows by keeping new text that extends the previous final. */
export function mergeTranscriptWindow(previous: string, incoming: string): string {
  const prev = cleanTranscriptText(previous)
  const next = cleanTranscriptText(incoming)
  if (!next) {
    return prev
  }
  if (!prev) {
    return next
  }
  if (next.startsWith(prev) || next.includes(prev)) {
    return next
  }
  if (prev.includes(next)) {
    return prev
  }
  // Longest suffix/prefix overlap
  const max = Math.min(prev.length, next.length)
  for (let size = max; size >= 4; size -= 1) {
    if (prev.slice(-size) === next.slice(0, size)) {
      return `${prev}${next.slice(size)}`.replace(/\s+/g, ' ').trim()
    }
  }
  return `${prev} ${next}`.replace(/\s+/g, ' ').trim()
}

export function appendFinalLine(
  lines: TranscriptLine[],
  text: string,
  at = Date.now(),
  speaker?: TranscriptSpeaker
): TranscriptLine[] {
  if (!isUsableTranscript(text)) {
    return lines
  }
  const cleaned = cleanTranscriptText(text)
  const last = lines[lines.length - 1]
  if (last && !last.partial && last.text === cleaned && last.speaker === speaker) {
    return lines
  }
  if (last?.partial) {
    return [
      ...lines.slice(0, -1),
      { id: last.id, text: cleaned, at, speaker: speaker ?? last.speaker, partial: false }
    ]
  }
  return [...lines, { id: `t-${at}-${lines.length}`, text: cleaned, at, speaker, partial: false }]
}

/** Replace the line with the same id in place, or append it if it's new. */
export function upsertTranscriptLine(
  lines: TranscriptLine[],
  line: TranscriptLine
): TranscriptLine[] {
  const index = lines.findIndex((item) => item.id === line.id)
  if (index === -1) {
    return [...lines, line]
  }
  const next = lines.slice()
  next[index] = line
  return next
}

export function removeTranscriptLine(lines: TranscriptLine[], id: string): TranscriptLine[] {
  return lines.some((line) => line.id === id) ? lines.filter((line) => line.id !== id) : lines
}

export function speakerLabel(speaker: TranscriptSpeaker | undefined, selfName?: string): string {
  if (speaker === 'you') {
    return selfName?.trim() || 'You'
  }
  if (speaker === 'them') {
    return 'Them'
  }
  return ''
}

export function recentTranscriptText(
  lines: TranscriptLine[],
  maxChars = 4000,
  selfName?: string
): string {
  const parts: string[] = []
  let budget = maxChars
  for (let i = lines.length - 1; i >= 0 && budget > 0; i -= 1) {
    const line = lines[i]
    if (line.partial && !line.text.trim()) {
      continue
    }
    const label = speakerLabel(line.speaker, selfName)
    const body = label ? `${label}: ${line.text}` : line.text
    const chunk = body.slice(0, budget)
    parts.unshift(chunk)
    budget -= chunk.length + 1
  }
  return parts.join('\n')
}
