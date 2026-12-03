import Anthropic from '@anthropic-ai/sdk'
import type { ChatMessage, Gateway, LlmUsage } from './system-ai'
import { gatewayError } from './system-ai'

/** Lets Anthropic retry a declined request on its recommended fallback model. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'
const DEFAULT_MAX_TOKENS = 16_000

type ClaudeBlock =
  | { type: 'text'; text: string }
  | {
      type: 'image'
      source: {
        type: 'base64'
        media_type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
        data: string
      }
    }

type ClaudeMessage = { role: 'user' | 'assistant'; content: ClaudeBlock[] }

let cached: { key: string; baseURL: string; client: Anthropic } | undefined

function client(gateway: Gateway): Anthropic {
  if (cached && cached.key === gateway.key && cached.baseURL === gateway.url) return cached.client
  const instance = new Anthropic({
    apiKey: gateway.key,
    ...(gateway.url ? { baseURL: gateway.url } : {})
  })
  cached = { key: gateway.key, baseURL: gateway.url, client: instance }
  return instance
}

function toBlocks(content: ChatMessage['content']): ClaudeBlock[] {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  const blocks: ClaudeBlock[] = []
  for (const part of content) {
    if (part.type === 'text') {
      if (part.text) blocks.push({ type: 'text', text: part.text })
      continue
    }
    const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/s.exec(part.image_url.url)
    if (match) {
      blocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: match[1] as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp',
          data: match[2]
        }
      })
    }
  }
  return blocks
}

/**
 * Converts OpenAI-style chat messages to the Messages API shape: system text moves
 * to the top-level system field, and consecutive turns from the same role are merged
 * so the conversation alternates and starts with the user.
 */
export function toClaudeMessages(messages: ChatMessage[]): {
  system: string
  messages: ClaudeMessage[]
} {
  const system: string[] = []
  const out: ClaudeMessage[] = []
  for (const message of messages) {
    if (message.role === 'system') {
      const text = typeof message.content === 'string' ? message.content : ''
      if (text) system.push(text)
      continue
    }
    const blocks = toBlocks(message.content)
    if (!blocks.length) continue
    const last = out[out.length - 1]
    if (last && last.role === message.role) last.content.push(...blocks)
    else out.push({ role: message.role, content: blocks })
  }
  if (out[0]?.role === 'assistant') out.shift()
  return { system: system.join('\n\n'), messages: out }
}

/** Streams one reply from Claude through the official SDK. */
export async function streamClaude(
  gateway: Gateway,
  messages: ChatMessage[],
  onDelta: (chunk: string) => void,
  options: { maxTokens?: number } = {}
): Promise<{ text: string; usage?: LlmUsage }> {
  const converted = toClaudeMessages(messages)
  let text = ''
  try {
    const stream = client(gateway).beta.messages.stream({
      model: gateway.model,
      max_tokens: options.maxTokens || DEFAULT_MAX_TOKENS,
      ...(converted.system ? { system: converted.system } : {}),
      messages: converted.messages,
      betas: [FALLBACK_BETA],
      fallbacks: 'default'
    })
    stream.on('text', (delta) => {
      text += delta
      onDelta(delta)
    })
    const final = await stream.finalMessage()
    if (final.stop_reason === 'refusal') {
      const note = text
        ? '\n\n(Claude stopped this answer partway. Try rephrasing the question.)'
        : 'Claude declined to answer this request. Try rephrasing it.'
      text += note
      onDelta(note)
    }
    const promptTokens =
      (final.usage.input_tokens || 0) +
      (final.usage.cache_read_input_tokens || 0) +
      (final.usage.cache_creation_input_tokens || 0)
    const completionTokens = final.usage.output_tokens || 0
    return {
      text,
      usage: {
        promptTokens,
        completionTokens,
        costUsd: claudeCostUsd(promptTokens, completionTokens)
      }
    }
  } catch (error) {
    if (error instanceof Anthropic.APIError && error.status) {
      throw new Error(gatewayError(gateway, error.status, error.message))
    }
    throw new Error(
      `Claude is unavailable: ${error instanceof Error ? error.message : 'connection failed'}`
    )
  }
}

/** Estimate at Claude Opus 5.5 list prices ($4 / $20 per MTok) so usage limits still apply. */
function claudeCostUsd(promptTokens: number, completionTokens: number): number {
  return (promptTokens / 1_000_000) * 4 + (completionTokens / 1_000_000) * 20
}
