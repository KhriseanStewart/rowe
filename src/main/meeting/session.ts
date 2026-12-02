import { BrowserWindow, dialog } from 'electron'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import {
  audioStatus,
  pcm16FromWavOrPcm,
  float32FromPcm16,
  readRecentAudio,
  startAudioCapture,
  stopAudioCapture,
  writeWavPcm16
} from './audio-capture'
import { buildMeetingFileContext } from './files'
import {
  isMicReceiving,
  micFilledMs,
  pushMicPcm16,
  readRecentMic,
  startMicBuffer,
  stopMicBuffer
} from './mic-buffer'
import {
  createMeetingId,
  defaultMeetingTitle,
  deleteMeetingNote,
  getMeetingNote,
  listMeetingNotes,
  saveMeetingNote,
  searchMeetingNotes,
  type MeetingNote,
  type MeetingNoteDetail
} from './notes'
import { latestThemQuestion } from './prompt'
import { appendFinalLine, type TranscriptLine, type TranscriptSpeaker } from './transcript'
import { hasSpeech } from './vad'
import { ensureWhisperModel, transcribePcmFloat32, transcribeWavFile } from './whisper'
import { getGithubProfile } from '../github'
import { getActiveUserId, getUserProfile } from '../users'
import {
  createMeetingWindow,
  hideMeetingWindow,
  sendMeetingState,
  showMeetingWindow
} from './window'

export type MeetingState = {
  active: boolean
  listening: boolean
  preparing?: boolean
  modelReady?: boolean
  micEnabled?: boolean
  autoAnswer?: boolean
  /** Rowe profile name shown on your mic lines (local overlay only). */
  selfName?: string
  lines: TranscriptLine[]
  files: string[]
  selectedId?: string
  answer?: string
  question?: string
  status: 'idle' | 'listening' | 'preparing' | 'answering' | 'answered' | 'error'
  error?: string
  progress?: string
  meetingId?: string
  notes?: MeetingNote[]
}

const TICK_MS = 4500
const WINDOW_MS = 6000
/** Slightly longer mic window helps accent decoding with more phonetic context. */
const MIC_WINDOW_MS = 8000
const AUTO_ANSWER_COOLDOWN_MS = 6000
const NOTES_SAVE_EVERY_LINES = 2

let active = false
let listening = false
let preparing = false
let modelReady = false
let micEnabled = true
let autoAnswer = false
let lines: TranscriptLine[] = []
let files: string[] = []
let selectedId: string | undefined
let answer = ''
let question = ''
let status: MeetingState['status'] = 'idle'
let error: string | undefined
let progress: string | undefined
let tickTimer: ReturnType<typeof setInterval> | undefined
let busy = false
let meetingId: string | undefined
let meetingStartedAt = 0
let answers: Array<{ question: string; answer: string; at: number }> = []
let answeredQuestionIds = new Set<string>()
let lastAutoAnswerAt = 0
let linesSinceSave = 0
let notesCache: MeetingNote[] = []
let selfName = 'You'

/** Resolve a display name for your mic lines. Never shared with Zoom peers. */
export async function resolveSelfDisplayName(): Promise<string> {
  try {
    const uid = getActiveUserId()
    if (uid) {
      const profile = await getUserProfile(uid)
      const username = profile?.username?.trim()
      if (username) {
        return username
      }
    }
  } catch {
    // Not signed in or profile unavailable — fall through.
  }
  const github = getGithubProfile()
  const fromGithub = github?.name?.trim() || github?.login?.trim()
  if (fromGithub) {
    return fromGithub
  }
  return 'You'
}

export function getMeetingState(): MeetingState {
  return {
    active,
    listening,
    preparing,
    modelReady,
    micEnabled,
    autoAnswer,
    selfName,
    lines: [...lines],
    files: [...files],
    selectedId,
    answer,
    question,
    status,
    error,
    progress,
    meetingId,
    notes: notesCache
  }
}

export function isMeetingActive(): boolean {
  return active
}

export async function startMeeting(): Promise<MeetingState> {
  if (active) {
    showMeetingWindow({ reposition: false })
    refreshNotes()
    emit()
    return getMeetingState()
  }

  active = true
  listening = false
  preparing = true
  status = 'preparing'
  error = undefined
  answer = ''
  question = ''
  lines = []
  selectedId = undefined
  answers = []
  answeredQuestionIds = new Set()
  lastAutoAnswerAt = 0
  linesSinceSave = 0
  meetingStartedAt = Date.now()
  meetingId = createMeetingId(meetingStartedAt)
  selfName = 'You'
  progress = 'Downloading Whisper small.en (better for accents)…'
  refreshNotes()
  createMeetingWindow()
  showMeetingWindow({ reposition: true })
  persistNotes()
  emit()

  try {
    selfName = await resolveSelfDisplayName()
    persistNotes()
    emit()
    await ensureWhisperModel((pct) => {
      progress = `Downloading Whisper small.en… ${pct}%`
      emit()
    })
    modelReady = true
    progress = 'Starting system + microphone capture…'
    emit()
    const capture = await startAudioCapture()
    if (capture.error && !capture.running) {
      throw new Error(capture.error)
    }
    startMicBuffer()
    listening = true
    preparing = false
    status = 'listening'
    progress = undefined
    persistNotes()
    startTick()
    emit()
  } catch (err) {
    preparing = false
    listening = false
    status = 'error'
    error = err instanceof Error ? err.message : 'Could not start Meeting Mode'
    progress = undefined
    stopMicBuffer()
    emit()
  }

  return getMeetingState()
}

export function stopMeeting(): MeetingState {
  stopTick()
  stopAudioCapture()
  stopMicBuffer()
  const finishedId = meetingId
  const shouldSummarize = Boolean(finishedId && (lines.length >= 2 || answers.length >= 1))
  if (meetingId) {
    persistNotes(true)
  }
  active = false
  listening = false
  preparing = false
  status = 'idle'
  error = undefined
  progress = undefined
  const nameForSummary = selfName
  selfName = 'You'
  hideMeetingWindow()
  refreshNotes()
  emit()
  if (shouldSummarize && finishedId) {
    void import('./summary').then(({ summarizeMeetingNote }) =>
      summarizeMeetingNote(finishedId, nameForSummary).then((result) => {
        if (result.ok) {
          refreshNotes()
          emit()
        }
      })
    )
  }
  return getMeetingState()
}

export function setListening(on: boolean): MeetingState {
  if (!active) {
    return getMeetingState()
  }
  if (on) {
    void startAudioCapture()
      .then(() => {
        startMicBuffer()
        listening = true
        status = answer ? 'answered' : 'listening'
        startTick()
        emit()
      })
      .catch((err) => {
        error = err instanceof Error ? err.message : 'Audio capture failed'
        status = 'error'
        emit()
      })
  } else {
    stopTick()
    stopAudioCapture()
    stopMicBuffer()
    listening = false
    status = answer ? 'answered' : 'idle'
    persistNotes()
    emit()
  }
  return getMeetingState()
}

export function setMicEnabled(on: boolean): MeetingState {
  micEnabled = on
  if (!on) {
    stopMicBuffer()
  } else if (listening) {
    startMicBuffer()
  }
  emit()
  return getMeetingState()
}

export function setAutoAnswer(on: boolean): MeetingState {
  autoAnswer = on
  emit()
  return getMeetingState()
}

export function ingestMicChunk(samples: ArrayLike<number>): void {
  if (!active || !listening || !micEnabled) {
    return
  }
  if (!isMicReceiving()) {
    startMicBuffer()
  }
  pushMicPcm16(samples)
}

export function selectTranscriptLine(id?: string): MeetingState {
  selectedId = id
  emit()
  return getMeetingState()
}

export async function addMeetingFiles(sender?: Electron.WebContents): Promise<MeetingState> {
  const window = sender ? BrowserWindow.fromWebContents(sender) : BrowserWindow.getFocusedWindow()
  const result = window
    ? await dialog.showOpenDialog(window, {
        title: 'Add meeting context files',
        properties: ['openFile', 'multiSelections']
      })
    : await dialog.showOpenDialog({
        title: 'Add meeting context files',
        properties: ['openFile', 'multiSelections']
      })
  if (!result.canceled && result.filePaths.length) {
    for (const path of result.filePaths) {
      if (!files.includes(path)) {
        files.push(path)
      }
    }
    persistNotes()
    emit()
  }
  return getMeetingState()
}

export function removeMeetingFile(path: string): MeetingState {
  files = files.filter((item) => item !== path)
  persistNotes()
  emit()
  return getMeetingState()
}

export function meetingFileContext(): string {
  return buildMeetingFileContext(files)
}

export function listNotes(): MeetingNote[] {
  refreshNotes()
  return notesCache
}

export function searchNotes(query: string): MeetingNote[] {
  notesCache = searchMeetingNotes(query)
  emit()
  return notesCache
}

export function openNote(id: string): MeetingNoteDetail | undefined {
  return getMeetingNote(id)
}

export function removeNote(id: string): MeetingNote[] {
  deleteMeetingNote(id)
  refreshNotes()
  emit()
  return notesCache
}

export async function exportNotesTxt(
  sender?: Electron.WebContents
): Promise<{ canceled: true } | { canceled: false; path: string; count: number }> {
  const { exportAllMeetingNotesTxt } = await import('./notes-export')
  return exportAllMeetingNotesTxt(sender, selfName || 'You')
}

export async function summarizeNote(
  id: string
): Promise<{ ok: true; note: MeetingNoteDetail } | { ok: false; error: string }> {
  const { summarizeMeetingNote } = await import('./summary')
  const result = await summarizeMeetingNote(String(id || ''), selfName || 'You')
  if (result.ok) {
    refreshNotes()
    emit()
  }
  return result
}

function startTick(): void {
  stopTick()
  tickTimer = setInterval(() => {
    void tickTranscribe()
  }, TICK_MS)
}

function stopTick(): void {
  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = undefined
  }
}

async function tickTranscribe(): Promise<void> {
  if (!active || !listening || busy) {
    return
  }
  busy = true
  try {
    const promptBase = {
      selfName,
      recentLines: lines.slice(-8).map((line) => ({ speaker: line.speaker, text: line.text }))
    }
    const systemStatus = audioStatus()
    if (systemStatus.filledMs >= 1200) {
      const text = await transcribeBytes(readRecentAudio(WINDOW_MS), {
        ...promptBase,
        speaker: 'them'
      })
      if (text) {
        pushLine(text, 'them')
      }
    }

    if (micEnabled && micFilledMs() >= 1200) {
      const pcm = readRecentMic(MIC_WINDOW_MS)
      if (hasSpeech(pcm)) {
        const text = await transcribePcm(pcm, {
          ...promptBase,
          speaker: 'you'
        })
        if (text) {
          pushLine(text, 'you')
        }
      }
    }

    maybeAutoAnswer()
  } catch (err) {
    console.error('[rowe] meeting transcribe', err)
  } finally {
    busy = false
  }
}

async function transcribeBytes(
  bytes: Uint8Array,
  promptInput?: {
    speaker?: TranscriptSpeaker
    selfName?: string
    recentLines?: Array<{ speaker?: TranscriptSpeaker; text: string }>
  }
): Promise<string> {
  if (bytes.byteLength < 3200) {
    return ''
  }
  const pcm = pcm16FromWavOrPcm(bytes)
  if (!hasSpeech(pcm)) {
    return ''
  }
  return transcribePcm(pcm, promptInput)
}

async function transcribePcm(
  pcm: Int16Array,
  promptInput?: {
    speaker?: TranscriptSpeaker
    selfName?: string
    recentLines?: Array<{ speaker?: TranscriptSpeaker; text: string }>
  }
): Promise<string> {
  if (pcm.length < 1600) {
    return ''
  }
  try {
    return await transcribePcmFloat32(float32FromPcm16(pcm), promptInput)
  } catch {
    const dir = join(tmpdir(), 'rowe-meeting')
    mkdirSync(dir, { recursive: true })
    const wavPath = join(dir, `chunk-${Date.now()}.wav`)
    writeFileSync(wavPath, writeWavPcm16(pcm))
    return transcribeWavFile(wavPath, promptInput)
  }
}

function pushLine(text: string, speaker: TranscriptSpeaker): void {
  lines = appendFinalLine(lines, text, Date.now(), speaker)
  if (lines.length > 200) {
    lines = lines.slice(-160)
  }
  linesSinceSave += 1
  if (linesSinceSave >= NOTES_SAVE_EVERY_LINES) {
    persistNotes()
    linesSinceSave = 0
  }
  emit()
}

function maybeAutoAnswer(): void {
  if (!autoAnswer || status === 'answering') {
    return
  }
  if (Date.now() - lastAutoAnswerAt < AUTO_ANSWER_COOLDOWN_MS) {
    return
  }
  const hit = latestThemQuestion(lines, answeredQuestionIds)
  if (!hit) {
    return
  }
  selectedId = hit.id
  answeredQuestionIds.add(hit.id)
  lastAutoAnswerAt = Date.now()
  emit()
  void import('./answer').then(({ answerMeetingQuestion }) => answerMeetingQuestion())
}

function persistNotes(final = false): void {
  if (!meetingId) {
    return
  }
  try {
    saveMeetingNote({
      id: meetingId,
      title: defaultMeetingTitle(meetingStartedAt),
      startedAt: meetingStartedAt,
      endedAt: final ? Date.now() : undefined,
      lines,
      files,
      answers
    })
    refreshNotes()
  } catch (err) {
    console.error('[rowe] meeting notes save', err)
  }
}

function refreshNotes(): void {
  try {
    notesCache = listMeetingNotes()
  } catch {
    notesCache = []
  }
}

function emit(): void {
  sendMeetingState(getMeetingState())
}

/** Hide the speakable answer so the transcript stays readable while presenting. */
export function clearMeetingAnswer(): MeetingState {
  answer = ''
  question = ''
  error = undefined
  if (status === 'answering' || status === 'answered' || status === 'error') {
    status = listening ? 'listening' : 'idle'
  }
  emit()
  return getMeetingState()
}

export function setMeetingAnswerState(partial: {
  status?: MeetingState['status']
  answer?: string
  question?: string
  error?: string
}): void {
  if (partial.status) {
    status = partial.status
  }
  if (partial.answer !== undefined) {
    answer = partial.answer
  }
  if (partial.question !== undefined) {
    question = partial.question
  }
  if (partial.error !== undefined) {
    error = partial.error
  }
  if (status === 'answered' && question.trim() && answer.trim()) {
    answers.push({ question, answer, at: Date.now() })
    if (selectedId) {
      answeredQuestionIds.add(selectedId)
    }
    persistNotes()
  }
  emit()
}
