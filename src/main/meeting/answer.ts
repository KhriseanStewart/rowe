import { getCursorApiKey, sendCursorPrompt } from '../cursor'
import { answerWithRag, ragIsConfigured, streamQuickAnswer } from '../rag/system-ai'
import { selectedReadyProjects } from '../rag/projects'
import { resolveProjectsForQuestion } from '../rag/workspace'
import { getSettings, planAllowsAskLocal, recordLocalPlanUsage } from '../settings'
import {
  buildMeetingMessages,
  buildMeetingPrompt,
  looksLikeCodeQuestion,
  pickMeetingEngine,
  pickMeetingQuestion
} from './prompt'
import { screenContextForAnswer } from './screen-cache'
import { getMeetingState, meetingFileContext, setMeetingAnswerState } from './session'
import { showMeetingWindow } from './window'

/** ~20 seconds of speech is ~60 words; leave headroom for a clarifying question. */
const SPOKEN_ANSWER_MAX_TOKENS = 220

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

  const engine = pickMeetingEngine({
    codeQuestion: looksLikeCodeQuestion(question),
    cursorConnected: Boolean(getCursorApiKey()),
    gatewayConfigured: ragIsConfigured(),
    systemAiSelected: getSettings().companionAi === 'system'
  })

  if (!engine) {
    setMeetingAnswerState({
      status: 'error',
      error: 'Add an OpenRouter key (fastest), or connect a Cursor key in Rowe.'
    })
    return
  }

  // Keep whatever size/position the user set, and don't take focus from the call.
  showMeetingWindow({ reposition: false })
  setMeetingAnswerState({ status: 'answering', question, answer: '', error: undefined })

  try {
    const screen = await screenContextForAnswer()
    const promptInput = {
      question,
      lines: state.lines,
      screenApp: screen?.context.appName || screen?.appName,
      screenTitle: screen?.context.windowTitle || screen?.context.title,
      screenText: screen?.context.text,
      fileContext: meetingFileContext(),
      selfName: state.selfName
    }

    let output = ''
    const onDelta = (chunk: string): void => {
      output += chunk
      setMeetingAnswerState({ status: 'answering', answer: output, question })
    }

    let final = ''
    if (engine === 'fast') {
      const { system, user } = buildMeetingMessages(promptInput)
      const result = await streamQuickAnswer({
        system,
        user,
        onDelta,
        maxTokens: SPOKEN_ANSWER_MAX_TOKENS,
        modelEnv: 'MEETING_CHAT_MODEL'
      })
      final = result.text
      recordLocalPlanUsage({
        openRouterSpendUsd: result.usage?.costUsd,
        promptTokens: result.usage?.promptTokens,
        completionTokens: result.usage?.completionTokens,
        askCount: 1,
        source: 'meeting-fast'
      })
    } else if (engine === 'system') {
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
        liveContext: buildMeetingPrompt(promptInput),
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
      final = await sendCursorPrompt(buildMeetingPrompt(promptInput), onDelta)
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
