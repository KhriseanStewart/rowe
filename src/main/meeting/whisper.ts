import { app } from 'electron'
import { createWriteStream, existsSync, mkdirSync, statSync } from 'fs'
import { get } from 'https'
import { join } from 'path'
import { pipeline } from 'stream/promises'
import { cleanTranscriptText, isUsableTranscript } from './transcript'
import { buildWhisperDecodeOptions, buildWhisperPrompt, type WhisperPromptInput } from './whisper-prompt'

// small.en is slower than base but much better on non-US accents.
const MODEL_NAME = 'ggml-small.en.bin'
const MODEL_URL =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin'
const MIN_MODEL_BYTES = 200_000_000

type WhisperModule = {
  transcribe: (opts: Record<string, unknown>) => Promise<{
    transcription?: string[][] | string[] | string
    text?: string
  }>
}

let whisperMod: WhisperModule | undefined
let whisperLoadError: string | undefined

export function whisperModelPath(): string {
  return join(app.getPath('userData'), 'whisper', MODEL_NAME)
}

export async function ensureWhisperModel(
  onProgress?: (pct: number) => void
): Promise<string> {
  const dest = whisperModelPath()
  const dir = join(app.getPath('userData'), 'whisper')
  mkdirSync(dir, { recursive: true })
  if (existsSync(dest) && statSync(dest).size > MIN_MODEL_BYTES) {
    return dest
  }
  await downloadFile(MODEL_URL, dest, onProgress)
  return dest
}

async function loadWhisper(): Promise<WhisperModule> {
  if (whisperMod) {
    return whisperMod
  }
  if (whisperLoadError) {
    throw new Error(whisperLoadError)
  }
  try {
    const mod = (await import('@kutalia/whisper-node-addon')) as WhisperModule & {
      default?: WhisperModule
      transcribe?: WhisperModule['transcribe']
    }
    if (typeof mod.transcribe === 'function') {
      whisperMod = { transcribe: mod.transcribe.bind(mod) }
    } else if (mod.default && typeof mod.default.transcribe === 'function') {
      whisperMod = mod.default
    } else {
      throw new Error('whisper.transcribe missing')
    }
    return whisperMod
  } catch (error) {
    whisperLoadError = error instanceof Error ? error.message : 'Failed to load Whisper addon'
    throw new Error(whisperLoadError)
  }
}

function decodeOptions(promptInput?: WhisperPromptInput): Record<string, unknown> {
  const prompt = buildWhisperPrompt(promptInput)
  return buildWhisperDecodeOptions(prompt)
}

export async function transcribeWavFile(
  wavPath: string,
  promptInput?: WhisperPromptInput
): Promise<string> {
  const model = await ensureWhisperModel()
  const whisper = await loadWhisper()
  const result = await whisper.transcribe({
    fname_inp: wavPath,
    model,
    ...decodeOptions(promptInput)
  })
  return extractText(result)
}

export async function transcribePcmFloat32(
  pcm: Float32Array,
  promptInput?: WhisperPromptInput
): Promise<string> {
  const model = await ensureWhisperModel()
  const whisper = await loadWhisper()
  try {
    const result = await whisper.transcribe({
      pcmf32: pcm,
      model,
      ...decodeOptions(promptInput)
    })
    return extractText(result)
  } catch {
    // Older builds may only accept file input; caller should fall back to WAV.
    throw new Error('PCM transcription unsupported; use WAV file path')
  }
}

function extractText(
  result: { transcription?: string[][] | string[] | string; text?: string } | string
): string {
  if (typeof result === 'string') {
    return finalize(result)
  }
  if (typeof result.text === 'string') {
    return finalize(result.text)
  }
  if (typeof result.transcription === 'string') {
    return finalize(result.transcription)
  }
  if (Array.isArray(result.transcription)) {
    const parts = result.transcription.map((part) => {
      if (typeof part === 'string') {
        return part
      }
      if (Array.isArray(part)) {
        // whisper-node often returns [timestamp, text]
        return part[part.length - 1] || ''
      }
      return ''
    })
    return finalize(parts.join(' '))
  }
  return ''
}

function finalize(text: string): string {
  const cleaned = cleanTranscriptText(text)
  return isUsableTranscript(cleaned) ? cleaned : ''
}

function downloadFile(
  url: string,
  dest: string,
  onProgress?: (pct: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = (current: string, redirects = 0): void => {
      get(current, (response) => {
        if (
          response.statusCode &&
          response.statusCode >= 300 &&
          response.statusCode < 400 &&
          response.headers.location &&
          redirects < 5
        ) {
          request(response.headers.location, redirects + 1)
          return
        }
        if (response.statusCode !== 200) {
          reject(new Error(`Whisper model download failed (${response.statusCode})`))
          return
        }
        const total = Number(response.headers['content-length'] || 0)
        let received = 0
        response.on('data', (chunk: Buffer) => {
          received += chunk.length
          if (total > 0) {
            onProgress?.(Math.min(99, Math.round((received / total) * 100)))
          }
        })
        const out = createWriteStream(dest)
        void pipeline(response, out)
          .then(() => {
            onProgress?.(100)
            resolve()
          })
          .catch(reject)
      }).on('error', reject)
    }
    request(url)
  })
}
