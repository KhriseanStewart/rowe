import { describe, expect, test } from 'bun:test'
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

    expect(calls).toEqual([true])
    expect(handlers.show?.length).toBe(1)

    handlers.show[0]()
    expect(calls).toEqual([true, true])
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

    expect(calls).toEqual([])
  })
})
