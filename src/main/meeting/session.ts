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
import { isMicReceiving, pushMicPcm16, startMicBuffer, stopMicBuffer } from './mic-buffer'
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
import { latestThemQuestion, looksLikeQuestion } from './prompt'
import { clearScreenContextCache, prefetchScreenContext } from './screen-cache'
import { SpeechSegmenter, type SegmentEvent } from './segmenter'
import { TranscribeQueue, type TranscribeJob } from './transcribe-queue'
import {
  cleanTranscriptText,
  isUsableTranscript,
  removeTranscriptLine,
  upsertTranscriptLine,
  type TranscriptLine,
  type TranscriptSpeaker
} from './transcript'
import { ensureWhisperModel, transcribePcmFloat32, transcribeWavFile } from './whisper'
import { getGithubProfile } from '../github'
import { getActiveUserId, getUserProfile } from '../users'
import {
  createMeetingWindow,
  hideMeetingWindow,
  sendMeetingScroll,
  sendMeetingState,
  showMeetingWindow,
  toggleMeetingWindow
} from './window'
import { registerMeetingHotkeys, unregisterMeetingHotkeys, type MeetingHotkeyInfo } from './hotkeys'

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
  /** Global shortcuts active while the meeting runs. */
  hotkeys?: MeetingHotkeyInfo[]
  /** Set when another app already owns some of the shortcuts. */
  hotkeyWarning?: string
}

/** How often new system audio is pulled into the segmenter. */
const SYSTEM_POLL_MS = 200
/** Lines sent to the overlay; the full transcript is kept in memory and in notes. */
const LIVE_LINES = 200
/** On stop, wait this long for queued speech to finish transcribing. */
const STOP_DRAIN_MS = 20_000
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
let systemPollTimer: ReturnType<typeof setInterval> | undefined
let systemLastReadAt = 0
let segmenters: Record<TranscriptSpeaker, SpeechSegmenter> = {
  them: new SpeechSegmenter(),
  you: new SpeechSegmenter()
}
/** The in-progress (partial) line per speaker, tied to the segment it shows. */
let openLines: Partial<Record<TranscriptSpeaker, { lineId: string; segmentId: number }>> = {}
const transcribeQueue = new TranscribeQueue(runTranscribeJob, applyTranscribeResult, (job, err) =>
  console.error(`[rowe] meeting transcribe (${job.source} ${job.kind})`, err)
)
let meetingId: string | undefined
let meetingStartedAt = 0
let answers: Array<{ question: string; answer: string; at: number }> = []
let answeredQuestionIds = new Set<string>()
let lastAutoAnswerAt = 0
let linesSinceSave = 0
let notesCache: MeetingNote[] = []
let selfName = 'You'
let hotkeys: MeetingHotkeyInfo[] = []
let hotkeyWarning: string | undefined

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
    lines: lines.slice(-LIVE_LINES),
    files: [...files],
    selectedId,
    answer,
    question,
    status,
    error,
    progress,
    meetingId,
    notes: notesCache,
    hotkeys,
    hotkeyWarning
  }
}

function enableMeetingHotkeys(): void {
  const result = registerMeetingHotkeys({
    answer: () => {
      if (status === 'answering') return
      void import('./answer').then(({ answerMeetingQuestion }) => answerMeetingQuestion())
    },
    toggle: () => toggleMeetingWindow(),
    scrollUp: () => sendMeetingScroll('up'),
    scrollDown: () => sendMeetingScroll('down'),
    clear: () => {
      clearMeetingAnswer()
    }
  })
  hotkeys = result.active
  hotkeyWarning = result.failed.length
    ? `In use by another app: ${result.failed.join(', ')}`
    : undefined
}

function disableMeetingHotkeys(): void {
  unregisterMeetingHotkeys()
  hotkeys = []
  hotkeyWarning = undefined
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
  resetSegmentation()
  clearScreenContextCache()
  meetingStartedAt = Date.now()
  meetingId = createMeetingId(meetingStartedAt)
  selfName = 'You'
  progress = 'Downloading Whisper small.en (better for accents)…'
  refreshNotes()
  createMeetingWindow()
  showMeetingWindow({ reposition: true })
  enableMeetingHotkeys()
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
    startSystemPolling()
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
  disableMeetingHotkeys()
  stopSystemPolling(true)
  stopAudioCapture()
  stopMicBuffer()
  flushSegmenter('you')
  const finishedId = meetingId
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
  if (finishedId) {
    // Let speech that was still being transcribed land in the notes, then summarize.
    void transcribeQueue.drain(STOP_DRAIN_MS).then(() => {
      if (meetingId !== finishedId) {
        return // a new meeting started meanwhile; its reset discarded the leftovers
      }
      dropOpenPartialLines()
      persistNotes(true)
      const finalLines = lines.filter((line) => !line.partial)
      if (finalLines.length < 2 && answers.length < 1) {
        return
      }
      void import('./summary').then(({ summarizeMeetingNote }) =>
        summarizeMeetingNote(finishedId, nameForSummary).then((result) => {
          if (result.ok) {
            refreshNotes()
            emit()
          }
        })
      )
    })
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
        startSystemPolling()
        emit()
      })
      .catch((err) => {
        error = err instanceof Error ? err.message : 'Audio capture failed'
        status = 'error'
        emit()
      })
  } else {
    stopSystemPolling(true)
    stopAudioCapture()
    stopMicBuffer()
    flushSegmenter('you')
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
    flushSegmenter('you')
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
  enqueueSegments('you', segmenters.you.push(samples))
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

/**
 * Live transcription pipeline:
 *   system audio (polled) ─┐
 *                          ├─> SpeechSegmenter per speaker ─> TranscribeQueue ─> lines
 *   mic chunks (pushed) ───┘
 * Each stretch of speech is transcribed exactly once as a `final` when the speaker
 * pauses; `partial` snapshots fill a live line while they're still talking.
 */
function resetSegmentation(): void {
  stopSystemPolling(false)
  transcribeQueue.clear()
  segmenters = { them: new SpeechSegmenter(), you: new SpeechSegmenter() }
  openLines = {}
}

function startSystemPolling(): void {
  stopSystemPolling(false)
  systemLastReadAt = Date.now()
  systemPollTimer = setInterval(pollSystemAudio, SYSTEM_POLL_MS)
}

/** Stop pulling system audio; with `flush`, take the last slice and finish open speech. */
function stopSystemPolling(flush: boolean): void {
  if (systemPollTimer) {
    clearInterval(systemPollTimer)
    systemPollTimer = undefined
  }
  if (flush) {
    pollSystemAudio()
    flushSegmenter('them')
  }
}

/**
 * Pull the system audio captured since the last poll into the "them" segmenter.
 * The capture buffer is a rolling window that only supports "read the last N ms",
 * so we read exactly the wall-clock time elapsed since the previous read.
 */
function pollSystemAudio(): void {
  const now = Date.now()
  const elapsed = now - systemLastReadAt
  if (elapsed <= 0) {
    return
  }
  systemLastReadAt = now
  const filled = audioStatus().filledMs
  if (filled <= 0) {
    return
  }
  const bytes = readRecentAudio(Math.min(elapsed, filled))
  if (bytes.byteLength < 2) {
    return
  }
  enqueueSegments('them', segmenters.them.push(pcm16FromWavOrPcm(bytes)))
}

function flushSegmenter(source: TranscriptSpeaker): void {
  enqueueSegments(source, segmenters[source].flush())
}

function enqueueSegments(source: TranscriptSpeaker, events: SegmentEvent[]): void {
  for (const event of events) {
    transcribeQueue.enqueue({
      source,
      kind: event.type,
      segmentId: event.segmentId,
      pcm: event.pcm
    })
  }
}

function runTranscribeJob(job: TranscribeJob): Promise<string> {
  return transcribePcm(job.pcm, {
    selfName,
    speaker: job.source,
    recentLines: lines
      .filter((line) => !line.partial)
      .slice(-8)
      .map((line) => ({ speaker: line.speaker, text: line.text }))
  })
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

/** Put a transcription result into the transcript: update the live line or finalize it. */
function applyTranscribeResult(job: TranscribeJob, raw: string): void {
  const text = cleanTranscriptText(raw)
  const usable = isUsableTranscript(text)
  const open = openLines[job.source]
  const openForThis = open && open.segmentId === job.segmentId ? open : undefined

  if (open && !openForThis && job.kind === 'partial') {
    // A live line left over from an earlier segment can't be finalized any more.
    lines = removeTranscriptLine(lines, open.lineId)
    delete openLines[job.source]
  }

  const lineId = openForThis?.lineId ?? `t-${Date.now()}-${job.source}-${job.segmentId}`
  const at = lines.find((line) => line.id === lineId)?.at ?? Date.now()

  if (usable && job.source === 'them' && looksLikeQuestion(text)) {
    // Someone is asking something: read the screen now so an answer doesn't wait on it.
    void prefetchScreenContext()
  }

  if (job.kind === 'partial') {
    if (!usable) {
      return
    }
    lines = upsertTranscriptLine(lines, {
      id: lineId,
      text,
      at,
      speaker: job.source,
      partial: true
    })
    openLines[job.source] = { lineId, segmentId: job.segmentId }
    emit()
    return
  }

  if (openForThis) {
    delete openLines[job.source]
  }
  if (!usable) {
    if (openForThis) {
      lines = removeTranscriptLine(lines, openForThis.lineId)
      emit()
    }
    return
  }
  lines = upsertTranscriptLine(lines, { id: lineId, text, at, speaker: job.source, partial: false })
  linesSinceSave += 1
  if (linesSinceSave >= NOTES_SAVE_EVERY_LINES) {
    persistNotes()
    linesSinceSave = 0
  }
  emit()
  maybeAutoAnswer()
}

/** Remove live lines that never got a final (e.g. after stopping). */
function dropOpenPartialLines(): void {
  lines = lines.filter((line) => !line.partial)
  openLines = {}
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
      // The whole meeting (only the overlay view is capped), minus in-progress lines.
      lines: lines.filter((line) => !line.partial),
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
