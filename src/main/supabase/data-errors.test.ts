import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { dataErrorMessage } from './data-errors'

describe('data errors', () => {
  it('gives schema and session failures actionable messages without database internals', () => {
    assert.match(
      dataErrorMessage({ code: 'PGRST106', message: 'Invalid schema: rowe' }),
      /data service is not ready/
    )
    assert.doesNotMatch(
      dataErrorMessage({ code: '42P01', message: 'relation rowe.accounts does not exist' }),
      /accounts/
    )
    assert.match(dataErrorMessage({ code: 'PT401' }), /Sign in again/)
    assert.match(dataErrorMessage({ message: 'TypeError: fetch failed' }), /connection/)
  })
  it('preserves intentional business errors and offers recovery for constraints', () => {
    assert.equal(
      dataErrorMessage({ code: 'PT400', message: 'That plan is not available yet.' }),
      'That plan is not available yet.'
    )
    assert.match(dataErrorMessage({ code: '23505' }), /already exists/)
    assert.match(dataErrorMessage({ code: '23503' }), /Refresh/)
  })
})
