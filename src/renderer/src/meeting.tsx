import { FormEvent, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './assets/main.css'
import RoweMark from './components/RoweMark'

type TranscriptLine = {
  id: string
  text: string
  at: number
  speaker?: 'you' | 'them'
  partial?: boolean
}

type MeetingNote = {
  id: string
  title: string
  startedAt: number
  endedAt: number
  lineCount: number
  preview: string
  path: string
}

type MeetingState = {
  active: boolean
  listening: boolean
  preparing?: boolean
  modelReady?: boolean
  micEnabled?: boolean
  autoAnswer?: boolean
  selfName?: string
  lines: TranscriptLine[]
  files: string[]
  selectedId?: string
  answer?: string
  question?: string
  status: 'idle' | 'listening' | 'preparing' | 'answering' | 'answered' | 'error'
  error?: string
  progress?: string
  notes?: MeetingNote[]
  hotkeys?: Array<{ action: string; label: string; description: string }>
  hotkeyWarning?: string
}

function selfLabel(state: MeetingState): string {
  return state.selfName?.trim() || 'You'
}

const btn =
  'rounded-md border border-agent-stroke bg-agent-fill px-2.5 py-1 text-[12px] font-medium text-agent-text hover:bg-agent-fill-strong disabled:opacity-40'
const primary =
  'rounded-md bg-agent-accent px-2.5 py-1 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-40'

function Meeting(): React.JSX.Element {
  const [state, setState] = useState<MeetingState>({
    active: false,
    listening: false,
    micEnabled: true,
    autoAnswer: false,
    lines: [],
    files: [],
    status: 'idle'
  })
  const [tab, setTab] = useState<'live' | 'notes'>('live')
  const [noteQuery, setNoteQuery] = useState('')
  const [notes, setNotes] = useState<MeetingNote[]>([])
  const [opened, setOpened] = useState<string>('')
  const [openedId, setOpenedId] = useState<string>('')
  const [notesBusy, setNotesBusy] = useState<string>('')
  const [wide, setWide] = useState(false)
  const [answerCollapsed, setAnswerCollapsed] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const transcriptScrollRef = useRef<HTMLDivElement>(null)
  const answerScrollRef = useRef<HTMLDivElement>(null)
  const micRef = useRef<{
    stream?: MediaStream
    context?: AudioContext
    processor?: ScriptProcessorNode
  }>({})
  const lastMicSend = useRef(0)

  useEffect(() => {
    return window.api.onMeetingState((next) => {
      setState(next)
      if (next.notes) {
        setNotes(next.notes)
      }
      if (next.status === 'answering' || next.status === 'answered') {
        setAnswerCollapsed(false)
        setTab('live')
      }
    })
  }, [])

  // The overlay doesn't take keyboard focus (so clicks don't pull focus from the call);
  // only the Notes tab, which has a search box, needs it.
  useEffect(() => {
    void window.api.setMeetingFocusable(tab === 'notes')
  }, [tab])

  // Scroll hotkeys: page through the answer if one is showing, else the transcript.
  useEffect(() => {
    return window.api.onMeetingScroll((direction) => {
      const answerBox = answerScrollRef.current
      const target =
        answerBox && answerBox.scrollHeight > answerBox.clientHeight
          ? answerBox
          : transcriptScrollRef.current
      if (!target) return
      const step = Math.max(60, target.clientHeight * 0.8)
      target.scrollBy({ top: direction === 'up' ? -step : step, behavior: 'smooth' })
    })
  }, [])

  // Follow the newest line, including live (partial) text growing in place. Keyed on
  // the last line rather than the count, which stops changing once the view is capped.
  const lastLine = state.lines[state.lines.length - 1]
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'nearest' })
  }, [lastLine?.id, lastLine?.text])

  useEffect(() => {
    const node = shellRef.current
    if (!node || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0
      setWide(width >= 560)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const startMic = async (): Promise<void> => {
    if (micRef.current.stream) {
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          channelCount: 1
        },
        video: false
      })
      const context = new AudioContext()
      const source = context.createMediaStreamSource(stream)
      const processor = context.createScriptProcessor(4096, 1, 1)
      const inRate = context.sampleRate
      processor.onaudioprocess = (event): void => {
        const now = Date.now()
        // Cap IPC rate so resize/UI stays interactive during long calls.
        if (now - lastMicSend.current < 80) {
          return
        }
        lastMicSend.current = now
        const input = event.inputBuffer.getChannelData(0)
        const pcm = downsampleTo16k(input, inRate)
        if (pcm.length) {
          void window.api.sendMeetingMicChunk(pcm)
        }
      }
      source.connect(processor)
      processor.connect(context.destination)
      micRef.current = { stream, context, processor }
    } catch (error) {
      console.error('[rowe] mic start failed', error)
    }
  }

  const stopMic = (): void => {
    const current = micRef.current
    try {
      current.processor?.disconnect()
      current.stream?.getTracks().forEach((track) => track.stop())
      void current.context?.close()
    } catch {
      // already stopped
    }
    micRef.current = {}
  }

  useEffect(() => {
    const wantMic = state.active && state.listening && state.micEnabled !== false
    if (wantMic) {
      void startMic()
    } else {
      stopMic()
    }
    return () => {
      stopMic()
    }
  }, [state.active, state.listening, state.micEnabled])

  const fileName = (path: string): string => path.split(/[/\\]/).pop() || path

  const onSearchNotes = (event: FormEvent): void => {
    event.preventDefault()
    void window.api.searchMeetingNotes(noteQuery).then(setNotes)
  }

  const formatOpenedNote = (detail: {
    title: string
    summary?: string
    lines: TranscriptLine[]
    answers: Array<{ question: string; answer: string }>
  }): string => {
    const parts = [detail.title, '']
    if (detail.summary?.trim()) {
      parts.push('Summary', detail.summary.trim(), '')
    }
    parts.push('Transcript')
    if (!detail.lines.length) {
      parts.push('(no transcript yet)')
    } else {
      for (const line of detail.lines) {
        const label =
          line.speaker === 'you' ? selfLabel(state) : line.speaker === 'them' ? 'Them' : ''
        parts.push(label ? `${label}: ${line.text}` : line.text)
      }
    }
    if (detail.answers.length) {
      parts.push('', 'Answers')
      for (const item of detail.answers) {
        parts.push(`Q: ${item.question}`, `A: ${item.answer}`, '')
      }
    }
    return parts.join('\n').trim()
  }

  const openNote = async (id: string): Promise<void> => {
    const detail = await window.api.openMeetingNote(id)
    if (!detail) {
      return
    }
    setOpenedId(id)
    setOpened(formatOpenedNote(detail))
  }

  const exportNotes = async (): Promise<void> => {
    setNotesBusy('Exporting…')
    try {
      const result = await window.api.exportMeetingNotesTxt()
      if (result.canceled) {
        setNotesBusy('')
        return
      }
      setNotesBusy(`Saved ${result.count} meeting(s) to ${result.path}`)
    } catch (error) {
      setNotesBusy(error instanceof Error ? error.message : 'Export failed')
    }
  }

  const summarizeOpened = async (): Promise<void> => {
    if (!openedId) {
      return
    }
    setNotesBusy('Summarizing…')
    const result = await window.api.summarizeMeetingNote(openedId)
    if (!result.ok) {
      setNotesBusy(result.error)
      return
    }
    setOpened(formatOpenedNote(result.note))
    const next = await window.api.listMeetingNotes()
    setNotes(next)
    setNotesBusy('Summary saved')
  }

  const hasAnswerPanel = Boolean(state.question || state.answer || state.error)
  const statusLine =
    state.progress ||
    (state.listening
      ? state.autoAnswer
        ? 'Listening · auto-answer on'
        : state.micEnabled === false
          ? 'Meeting audio only'
          : 'Meeting + mic'
      : state.preparing
        ? 'Preparing…'
        : 'Paused')

  return (
    <div
      ref={shellRef}
      className="flex h-screen flex-col overflow-hidden rounded-xl border border-agent-stroke bg-agent-bg text-agent-text"
    >
      <header className="flex shrink-0 items-center gap-2 border-b border-agent-stroke px-3 py-2 [-webkit-app-region:drag]">
        <RoweMark className="size-5" />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold tracking-tight">Meeting Mode</div>
          <div className="truncate text-[11px] text-agent-text-soft">{statusLine}</div>
        </div>
        <button
          type="button"
          className={`${btn} [-webkit-app-region:no-drag] ${tab === 'live' ? 'bg-agent-fill-strong' : ''}`}
          onClick={() => setTab('live')}
        >
          Live
        </button>
        <button
          type="button"
          className={`${btn} [-webkit-app-region:no-drag] ${tab === 'notes' ? 'bg-agent-fill-strong' : ''}`}
          onClick={() => {
            setTab('notes')
            void window.api.listMeetingNotes().then(setNotes)
          }}
        >
          Notes
        </button>
        <button
          type="button"
          className={`${btn} [-webkit-app-region:no-drag]`}
          onClick={() => void window.api.stopMeeting()}
        >
          Close
        </button>
      </header>

      {/* Thin resize-friendly edge: never mark the whole shell as drag. */}
      <div className="h-1 shrink-0 [-webkit-app-region:no-drag]" />

      {tab === 'live' ? (
        <section className="flex min-h-0 flex-1 flex-col gap-2 p-2 [-webkit-app-region:no-drag]">
          <div className="flex shrink-0 flex-wrap gap-1.5">
            <button
              type="button"
              className={btn}
              onClick={() => void window.api.setMeetingMic(!(state.micEnabled !== false))}
              disabled={!state.active || state.preparing}
            >
              {state.micEnabled === false ? 'Mic off' : 'Mic on'}
            </button>
            <button
              type="button"
              className={btn}
              onClick={() => void window.api.setMeetingAutoAnswer(!state.autoAnswer)}
              disabled={!state.active || state.preparing}
            >
              {state.autoAnswer ? 'Auto on' : 'Auto off'}
            </button>
            <button
              type="button"
              className={btn}
              onClick={() => void window.api.setMeetingListening(!state.listening)}
              disabled={!state.active || state.preparing}
            >
              {state.listening ? 'Pause' : 'Listen'}
            </button>
            <button
              type="button"
              className={primary}
              disabled={state.status === 'answering' || state.preparing || !state.lines.length}
              onClick={() => void window.api.answerMeeting()}
            >
              {state.status === 'answering' ? 'Thinking…' : 'Answer'}
            </button>
            <button type="button" className={btn} onClick={() => void window.api.addMeetingFiles()}>
              Files
            </button>
            {state.files.map((path) => (
              <button
                key={path}
                type="button"
                className="rounded-md border border-agent-stroke bg-agent-fill px-2 py-0.5 text-[11px] text-agent-text-soft hover:text-agent-text"
                title={path}
                onClick={() => void window.api.removeMeetingFile(path)}
              >
                {fileName(path)} ×
              </button>
            ))}
          </div>

          {state.hotkeys?.length || state.hotkeyWarning ? (
            <p className="shrink-0 px-1 text-[10px] leading-snug text-agent-text-soft">
              {state.hotkeys
                ?.map((key) => `${key.label} ${key.description.toLowerCase()}`)
                .join(' · ')}
              {state.hotkeyWarning ? (
                <span className="ml-1 text-amber-400">({state.hotkeyWarning})</span>
              ) : null}
            </p>
          ) : null}

          <div
            className={`min-h-0 flex-1 gap-2 ${
              wide && hasAnswerPanel && !answerCollapsed ? 'grid grid-cols-2' : 'flex flex-col'
            }`}
          >
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-agent-stroke bg-agent-fill/40">
              <div className="flex shrink-0 items-center justify-between border-b border-agent-stroke px-2 py-1">
                <span className="text-[11px] font-medium text-agent-text-soft">Transcript</span>
                <span className="text-[10px] text-agent-text-soft">{selfLabel(state)} · Them</span>
              </div>
              <div ref={transcriptScrollRef} className="min-h-0 flex-1 overflow-y-auto p-2">
                {state.lines.length === 0 ? (
                  <p className="px-1 py-8 text-center text-[12px] text-agent-text-soft">
                    Waiting for speech. Them = call audio. {selfLabel(state)} = your mic.
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {state.lines.map((line) => {
                      const selected = line.id === state.selectedId
                      const label =
                        line.speaker === 'you'
                          ? selfLabel(state)
                          : line.speaker === 'them'
                            ? 'Them'
                            : ''
                      return (
                        <li key={line.id}>
                          <button
                            type="button"
                            aria-busy={line.partial || undefined}
                            className={`w-full rounded-md px-2 py-1.5 text-left text-[13px] leading-snug ${
                              selected
                                ? 'bg-agent-accent/20 text-agent-text'
                                : 'text-agent-text-soft hover:bg-agent-fill hover:text-agent-text'
                            } ${line.partial ? 'italic opacity-70' : ''}`}
                            onClick={() => void window.api.selectMeetingLine(line.id)}
                          >
                            {label ? (
                              <span
                                className={`mr-1.5 text-[10px] font-semibold tracking-wide ${
                                  line.speaker === 'you'
                                    ? 'text-emerald-400'
                                    : 'uppercase text-sky-400'
                                }`}
                              >
                                {label}
                              </span>
                            ) : null}
                            {line.text}
                            {line.partial ? '…' : null}
                          </button>
                        </li>
                      )
                    })}
                    <div ref={bottomRef} />
                  </ul>
                )}
              </div>
            </div>

            {hasAnswerPanel ? (
              <div
                className={`flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-agent-stroke bg-agent-fill/60 ${
                  wide && !answerCollapsed
                    ? 'h-full'
                    : answerCollapsed
                      ? 'max-h-10 shrink-0'
                      : 'max-h-[34%] shrink-0'
                }`}
              >
                <div className="flex shrink-0 items-center gap-2 border-b border-agent-stroke px-2 py-1">
                  <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-agent-text-soft">
                    {state.status === 'answering' ? 'Drafting answer…' : 'Say this'}
                  </span>
                  <button
                    type="button"
                    className={btn}
                    onClick={() => setAnswerCollapsed((value) => !value)}
                  >
                    {answerCollapsed ? 'Show' : 'Hide'}
                  </button>
                  <button
                    type="button"
                    className={btn}
                    onClick={() => void window.api.clearMeetingAnswer()}
                  >
                    Dismiss
                  </button>
                </div>
                {!answerCollapsed ? (
                  <div ref={answerScrollRef} className="min-h-0 flex-1 overflow-y-auto p-3">
                    {state.question ? (
                      <p className="mb-2 text-[11px] text-agent-text-soft">Q: {state.question}</p>
                    ) : null}
                    {state.error ? (
                      <p className="text-[13px] text-red-400">{state.error}</p>
                    ) : (
                      <p className="text-[15px] leading-relaxed text-agent-text">
                        {state.answer || (state.status === 'answering' ? '…' : '')}
                      </p>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
      ) : (
        <section className="flex min-h-0 flex-1 flex-col gap-2 p-2 [-webkit-app-region:no-drag]">
          <form className="flex gap-2" onSubmit={onSearchNotes}>
            <input
              className="min-w-0 flex-1 rounded-md border border-agent-stroke bg-agent-fill px-3 py-1.5 text-[13px] outline-none"
              placeholder="Search past meetings…"
              value={noteQuery}
              onChange={(event) => setNoteQuery(event.target.value)}
            />
            <button type="submit" className={btn}>
              Search
            </button>
          </form>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} onClick={() => void exportNotes()}>
              Export all .txt
            </button>
            <button
              type="button"
              className={btn}
              disabled={!openedId || notesBusy === 'Summarizing…'}
              onClick={() => void summarizeOpened()}
            >
              Summarize
            </button>
          </div>
          {notesBusy ? (
            <p className="truncate text-[11px] text-agent-text-soft" title={notesBusy}>
              {notesBusy}
            </p>
          ) : null}
          <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border border-agent-stroke bg-agent-fill/40 p-2">
            {notes.length === 0 ? (
              <p className="px-1 py-6 text-center text-[12px] text-agent-text-soft">
                Meetings save while you listen. Close to auto-summarize.
              </p>
            ) : (
              <ul className="space-y-1">
                {notes.map((note) => (
                  <li key={note.id} className="flex items-start gap-1">
                    <button
                      type="button"
                      className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left hover:bg-agent-fill"
                      onClick={() => void openNote(note.id)}
                    >
                      <div className="text-[13px] font-medium">{note.title}</div>
                      <div className="truncate text-[11px] text-agent-text-soft">
                        {note.lineCount} lines · {note.preview}
                      </div>
                    </button>
                    <button
                      type="button"
                      className="shrink-0 px-2 text-[11px] text-agent-text-soft hover:text-red-400"
                      onClick={() =>
                        void window.api.deleteMeetingNote(note.id).then((next) => {
                          setNotes(next)
                          if (openedId === note.id) {
                            setOpenedId('')
                            setOpened('')
                          }
                        })
                      }
                    >
                      Del
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {opened ? (
            <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-lg border border-agent-stroke bg-agent-fill/60 p-3 text-[12px] leading-relaxed text-agent-text-soft">
              {opened}
            </pre>
          ) : null}
        </section>
      )}
    </div>
  )
}

function downsampleTo16k(input: Float32Array, inRate: number): Int16Array {
  const outRate = 16000
  if (!input.length) {
    return new Int16Array()
  }
  if (Math.abs(inRate - outRate) < 1) {
    const pcm = new Int16Array(input.length)
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]))
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff
    }
    return pcm
  }
  const ratio = inRate / outRate
  const newLen = Math.floor(input.length / ratio)
  const pcm = new Int16Array(newLen)
  for (let i = 0; i < newLen; i += 1) {
    const s = Math.max(-1, Math.min(1, input[Math.floor(i * ratio)] ?? 0))
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff
  }
  return pcm
}

createRoot(document.getElementById('root')!).render(<Meeting />)
