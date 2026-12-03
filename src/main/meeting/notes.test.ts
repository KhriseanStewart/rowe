import { describe, test } from 'node:test'
import assert from 'node:assert/strict'

describe('meeting notes search ranking', () => {
  test('scores overlapping query words', () => {
    const rank = (hay: string, query: string): number => {
      const terms = query
        .toLowerCase()
        .split(/\s+/)
        .map((part) => part.trim())
        .filter((part) => part.length > 1)
      const text = hay.toLowerCase()
      return terms.reduce((score, term) => score + (text.includes(term) ? 1 : 0), 0)
    }
    assert.equal(rank('Q3 revenue growth margins', 'revenue margins'), 2)
    assert.equal(rank('hello world', 'revenue'), 0)
  })
})
