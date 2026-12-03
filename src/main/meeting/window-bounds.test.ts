import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveMeetingBounds, MIN_MEETING_SIZE } from './window-bounds'

describe('meeting window bounds', () => {
  test('preserves a user-resized window instead of snapping to default', () => {
    const next = resolveMeetingBounds(
      { x: 0, y: 0, width: 1920, height: 1080 },
      { x: 100, y: 80, width: 640, height: 720 }
    )
    assert.equal(next.width, 640)
    assert.equal(next.height, 720)
    assert.equal(next.x, 100)
    assert.equal(next.y, 80)
  })

  test('places a new window in the work area without shrinking below minimum', () => {
    const next = resolveMeetingBounds({ x: 0, y: 0, width: 1280, height: 800 })
    assert.ok(next.width >= MIN_MEETING_SIZE.width)
    assert.ok(next.height >= MIN_MEETING_SIZE.height)
    assert.ok(next.x + next.width <= 1280)
    assert.ok(next.y + next.height <= 800)
  })

  test('clamps an off-screen window back into the work area', () => {
    const next = resolveMeetingBounds(
      { x: 0, y: 0, width: 1000, height: 700 },
      { x: 900, y: 650, width: 500, height: 400 }
    )
    assert.equal(next.x + next.width, 1000)
    assert.equal(next.y + next.height, 700)
  })
})
