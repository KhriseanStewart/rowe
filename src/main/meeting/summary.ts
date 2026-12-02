import { getCursorApiKey, sendCursorPrompt } from '../cursor'
import { answerWithRag, ragIsConfigured } from '../rag/system-ai'
import { selectedReadyProjects } from '../rag/projects'
import { getSettings, planAllowsAskLocal, recordLocalPlanUsage } from '../settings'
import {
  getMeetingNote,
  saveMeetingNoteSummary,
  type MeetingNoteDetail
} from './notes'
import { recentTranscriptText, speakerLabel } from './transcript'

export function buildMeetingSummaryPrompt(
  detail: MeetingNoteDetail,
  selfName = 'You'
): string {
  const name = selfName.trim() || 'You'
  const transcript = detail.lines.length
    ? detail.lines
        .map((line) => {
          const label = speakerLabel(line.speaker, name)
          return label ? `${label}: ${line.text}` : line.text
        })
        .join('\n')
    : recentTranscriptText(detail.lines, 8000, name)

  const answers = detail.answers
    .map((item) => `Q: ${item.question}\nA: ${item.answer}`)
    .join('\n\n')

  return [
    'Summarize this video-meeting note for the user who attended.',
    'Write short plain notes they can skim later.',
    'Include: 1) 2-4 sentence overview, 2) key decisions, 3) action items (who/what if clear), 4) open questions.',
    'If a section has nothing, write "None".',
    'No markdown headings with #. Use simple labels like "Overview:" on their own line.',
    `In the transcript, "Them" is other people and "${name}" is the user.`,
    '',
    `Meeting: ${detail.title}`,
    '',
    transcript ? `Transcript:\n${transcript}` : 'Transcript: (empty)',
    '',
    answers ? `Spoken answers prepared during the call:\n${answers}` : ''
  ]
    .filter((line) => line !== undefined)
    .join('\n')
    .trim()
}

export type SummarizeMeetingResult =
  | { ok: true; note: MeetingNoteDetail }
  | { ok: false; error: string }

/** Generate and store a summary for one meeting note. */
export async function summarizeMeetingNote(
  id: string,
  selfName = 'You'
): Promise<SummarizeMeetingResult> {
  const detail = getMeetingNote(id)
  if (!detail) {
    return { ok: false, error: 'Meeting note not found.' }
  }
  if (!detail.lines.length && !detail.answers.length) {
    return { ok: false, error: 'Nothing to summarize yet — listen first.' }
  }

  const allowed = planAllowsAskLocal()
  if (!allowed.ok) {
    return { ok: false, error: allowed.message }
  }

  const engine = getCursorApiKey()
    ? 'cursor'
    : getSettings().companionAi === 'system' && ragIsConfigured()
      ? 'system'
      : undefined

  if (!engine) {
    return {
      ok: false,
      error: 'Connect a Cursor key in Rowe (recommended), or configure System AI.'
    }
  }

  const prompt = buildMeetingSummaryPrompt(detail, selfName)
  let streamed = ''
  let final = ''

  try {
    if (engine === 'system') {
      const projects = await selectedReadyProjects()
      if (!projects.length) {
        return {
          ok: false,
          error: 'Select an indexed reference project for System AI, or use Cursor.'
        }
      }
      const result = await answerWithRag({
        question: `Summarize meeting: ${detail.title}`,
        projectIds: projects.map((project) => project.id),
        subjectIds: [],
        referenceIds: [],
        liveContext: prompt,
        onDelta: (chunk) => {
          streamed += chunk
        }
      })
      final = result.text || streamed
      if (result.usage) {
        recordLocalPlanUsage({
          openRouterSpendUsd: result.usage.costUsd,
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          askCount: 1,
          source: 'meeting-summary-system'
        })
      } else {
        recordLocalPlanUsage({ askCount: 1, source: 'meeting-summary-system' })
      }
    } else {
      final = await sendCursorPrompt(prompt, (chunk) => {
        streamed += chunk
      })
      final = final || streamed
      recordLocalPlanUsage({ askCount: 1, source: 'meeting-summary-cursor' })
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Could not summarize.'
    }
  }

  const summary = (final || streamed).replace(/\r\n/g, '\n').trim()
  if (!summary) {
    return { ok: false, error: 'Summary came back empty.' }
  }

  const saved = saveMeetingNoteSummary(id, summary)
  if (!saved) {
    return { ok: false, error: 'Could not save summary.' }
  }
  return { ok: true, note: saved }
}
