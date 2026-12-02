import type { TranscriptSpeaker } from './transcript'

export type WhisperPromptInput = {
  speaker?: TranscriptSpeaker
  selfName?: string
  recentLines?: Array<{ speaker?: TranscriptSpeaker; text: string }>
}

/**
 * Seed Whisper with accent + recent context so mic lines (esp. Caribbean English)
 * decode toward the right words instead of nearby US-English guesses.
 */
export function buildWhisperPrompt(input: WhisperPromptInput = {}): string {
  const selfName = input.selfName?.trim() || 'You'
  const forMic = input.speaker !== 'them'
  const accentHint = forMic
    ? [
        `${selfName} is speaking Caribbean English with a Jamaican accent.`,
        'Prefer Jamaican and Caribbean English wording when speech is unclear.',
        'Transcribe exactly what was said in English. Do not translate or paraphrase.'
      ].join(' ')
    : 'Transcribe meeting audio in clear English. Do not translate or paraphrase.'

  const recent = (input.recentLines || [])
    .filter((line) => line.text.trim())
    .slice(-6)
    .map((line) => {
      const who =
        line.speaker === 'you' ? selfName : line.speaker === 'them' ? 'Them' : 'Speaker'
      return `${who}: ${line.text.trim()}`
    })
    .join(' ')

  const parts = [accentHint]
  if (recent) {
    parts.push(`Recent transcript: ${recent}`)
  }
  // whisper.cpp prompt is token-budgeted (~224 tokens). Stay under ~700 chars.
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 700)
}

export type WhisperDecodeOptions = {
  language: 'en'
  translate: false
  use_gpu: true
  no_timestamps: true
  no_prints: true
  temperature: number
  beam_size: number
  best_of: number
  prompt: string
}

export function buildWhisperDecodeOptions(prompt: string): WhisperDecodeOptions {
  return {
    language: 'en',
    translate: false,
    use_gpu: true,
    no_timestamps: true,
    no_prints: true,
    // Greedy-ish first pass is unstable on accents; beam search helps word choice.
    temperature: 0,
    beam_size: 5,
    best_of: 5,
    prompt: prompt.trim()
  }
}
