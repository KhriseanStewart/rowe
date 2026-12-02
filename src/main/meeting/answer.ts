import { screen } from 'electron'
import { getCursorApiKey, sendCursorPrompt } from '../cursor'
import { readScreenContext } from '../ax-context'
import { getFrontmostApp } from '../platform'
import { answerWithRag, ragIsConfigured } from '../rag/system-ai'
import { selectedReadyProjects } from '../rag/projects'
import { resolveProjectsForQuestion } from '../rag/workspace'
import { getSettings, planAllowsAskLocal, recordLocalPlanUsage } from '../settings'
import { buildMeetingPrompt, pickMeetingQuestion } from './prompt'
import {
  getMeetingState,
  meetingFileContext,
  setMeetingAnswerState
} from './session'
import { showMeetingWindow } from './window'

/**
 * Answer the selected / latest meeting question for the user to speak aloud.
 * Does not paste into Zoom — the overlay shows the spoken answer.
 */
export async function answerMeetingQuestion(): Promise<void> {
  const state = getMeetingState()
  if (!state.active) {
    return
  }

  const question = pickMeetingQuestion(state.lines, state.selectedId)
  if (!question.trim()) {
    setMeetingAnswerState({
      status: 'error',
      error: 'No transcript yet. Wait for someone to speak, then hit Answer.'
    })
    return
  }

  const allowed = planAllowsAskLocal()
  if (!allowed.ok) {
    setMeetingAnswerState({ status: 'error', error: allowed.message })
    return
  }

  // Prefer Cursor whenever a key is connected; System AI only if Cursor is missing.
  const engine = getCursorApiKey()
    ? 'cursor'
    : getSettings().companionAi === 'system' && ragIsConfigured()
      ? 'system'
      : undefined

  if (!engine) {
    setMeetingAnswerState({
      status: 'error',
      error: 'Connect a Cursor key in Rowe (recommended), or configure System AI.'
    })
    return
  }

  // Keep whatever size/position the user set — do not snap the overlay.
  showMeetingWindow({ reposition: false })
  setMeetingAnswerState({ status: 'answering', question, answer: '', error: undefined })

  try {
    const point = screen.getCursorScreenPoint()
    const appName = await getFrontmostApp()
    const context = await readScreenContext({ point, appName, selection: '' })
    const fileContext = meetingFileContext()
    const prompt = buildMeetingPrompt({
      question,
      lines: state.lines,
      screenApp: context.appName || appName,
      screenTitle: context.windowTitle || context.title,
      screenText: context.text,
      fileContext,
      selfName: state.selfName
    })

    let output = ''
    const onDelta = (chunk: string): void => {
      output += chunk
      setMeetingAnswerState({ status: 'answering', answer: output, question })
    }

    let final = ''
    if (engine === 'system') {
      const projects = await selectedReadyProjects()
      if (!projects.length) {
        throw new Error('Select an indexed reference project for System AI, or use Cursor.')
      }
      const resolved = await resolveProjectsForQuestion(
        question,
        projects.map((project) => project.id),
        []
      )
      const result = await answerWithRag({
        question,
        projectIds: resolved.projectIds,
        subjectIds: resolved.subjectIds,
        referenceIds: resolved.referenceIds,
        liveContext: prompt,
        resolutionNote: resolved.note,
        onDelta
      })
      final = result.text
      if (result.usage) {
        recordLocalPlanUsage({
          openRouterSpendUsd: result.usage.costUsd,
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          askCount: 1,
          source: 'meeting-system'
        })
      } else {
        recordLocalPlanUsage({ askCount: 1, source: 'meeting-system' })
      }
    } else {
      final = await sendCursorPrompt(prompt, onDelta)
      recordLocalPlanUsage({ askCount: 1, source: 'meeting-cursor' })
    }

    const text = (final.trim() || output.trim() || 'No answer.').replace(/\s+/g, ' ').trim()
    setMeetingAnswerState({ status: 'answered', answer: text, question })
  } catch (error) {
    setMeetingAnswerState({
      status: 'error',
      question,
      error: error instanceof Error ? error.message : 'Could not answer.'
    })
  }
}
