import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { excludeFromCapture } from './exclude-from-capture'

describe('excludeFromCapture', () => {
  test('enables content protection immediately and again on show', () => {
    const calls: boolean[] = []
    const handlers: Record<string, Array<() => void>> = {}
    const window = {
      isDestroyed: () => false,
      setContentProtection: (enabled: boolean) => {
        calls.push(enabled)
      },
      on: (event: string, fn: () => void) => {
        ;(handlers[event] ??= []).push(fn)
      }
    }

    excludeFromCapture(window)

    assert.deepEqual(calls, [true])
    assert.equal(handlers.show?.length, 1)

    handlers.show[0]()
    assert.deepEqual(calls, [true, true])
  })

  test('skips destroyed windows', () => {
    const calls: boolean[] = []
    const handlers: Record<string, Array<() => void>> = {}
    const window = {
      isDestroyed: () => true,
      setContentProtection: (enabled: boolean) => {
        calls.push(enabled)
      },
      on: (event: string, fn: () => void) => {
        ;(handlers[event] ??= []).push(fn)
      }
    }

    excludeFromCapture(window)
    handlers.show?.[0]?.()

    assert.deepEqual(calls, [])
  })
})
