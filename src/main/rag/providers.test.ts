import { describe, test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { toClaudeMessages } from './anthropic'
import { activeProvider, gateways, gatewayError } from './system-ai'

const KEYS = [
  'AI_PROVIDER',
  'RAG_AI_GATEWAY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL',
  'OPENAI_API_KEY',
  'OPENAI_CHAT_MODEL',
  'OPENROUTER_API_KEY',
  'RAG_OMNIROUTE_BASE_URL',
  'RAG_OMNIROUTE_API_KEY',
  'AI_BASE_URL',
  'AI_MODEL',
  'AI_API_KEY'
]

describe('AI providers', () => {
  let saved: Record<string, string | undefined>
  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]))
    for (const key of KEYS) delete process.env[key]
  })
  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })

  test('lists every configured provider with its own model', () => {
    process.env.ANTHROPIC_API_KEY = 'a'
    process.env.OPENAI_API_KEY = 'o'
    process.env.OPENROUTER_API_KEY = 'r'
    process.env.AI_BASE_URL = 'http://127.0.0.1:11434/v1'
    process.env.AI_MODEL = 'llama3.2'
    const list = gateways()
    assert.deepEqual(
      list.map((g) => [g.name, g.kind, g.model]),
      [
        ['Claude', 'anthropic', 'claude-opus-5-5'],
        ['OpenAI', 'openai', 'gpt-4o-mini'],
        ['OpenRouter', 'openai', 'openrouter/free'],
        ['Custom', 'openai', 'llama3.2']
      ]
    )
    assert.equal(list[1].url, 'https://api.openai.com/v1/chat/completions')
    assert.equal(list[3].url, 'http://127.0.0.1:11434/v1/chat/completions')
  })

  test('AI_PROVIDER picks which one answers first', () => {
    process.env.ANTHROPIC_API_KEY = 'a'
    process.env.OPENROUTER_API_KEY = 'r'
    assert.equal(activeProvider()?.name, 'Claude')
    process.env.AI_PROVIDER = 'openrouter'
    assert.equal(activeProvider()?.name, 'OpenRouter')
    process.env.AI_PROVIDER = 'anthropic'
    process.env.ANTHROPIC_MODEL = 'claude-sonnet-5-5'
    assert.deepEqual(activeProvider(), { name: 'Claude', model: 'claude-sonnet-5-5' })
  })

  test('names the right key in auth errors', () => {
    assert.match(gatewayError({ name: 'Claude', model: 'm' }, 401, ''), /ANTHROPIC_API_KEY/)
    assert.match(gatewayError({ name: 'OpenAI', model: 'm' }, 401, ''), /OPENAI_API_KEY/)
  })
})

describe('Claude message conversion', () => {
  test('moves system text out and merges same-role turns', () => {
    const out = toClaudeMessages([
      { role: 'system', content: 'Be brief.' },
      { role: 'assistant', content: 'Hi! (greeting before the user spoke)' },
      { role: 'user', content: 'one' },
      { role: 'user', content: 'two' },
      { role: 'assistant', content: 'ok' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'what is this?' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }
        ]
      }
    ])
    assert.equal(out.system, 'Be brief.')
    assert.deepEqual(
      out.messages.map((m) => [m.role, m.content.length]),
      [
        ['user', 2],
        ['assistant', 1],
        ['user', 2]
      ]
    )
    assert.deepEqual(out.messages[2].content[1], {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'AAAA' }
    })
  })
})
