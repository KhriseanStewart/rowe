import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mergeUpdateMetadata } from '../../scripts/merge-update-metadata.mjs'
const metadata = (
  arch: string,
  version = '1.0.1'
): { version: string; files: { url: string; sha512: string; size: number }[] } => ({
  version,
  files: [{ url: `rowe-${version}-${arch}-mac.zip`, sha512: `hash-${arch}`, size: 123 }]
})
describe('release metadata', () => {
  it('keeps both Mac architectures in the update feed', () => {
    assert.equal(mergeUpdateMetadata([metadata('arm64'), metadata('x64')]).files.length, 2)
  })
  it('rejects incomplete or mismatched releases', () => {
    assert.throws(
      () => mergeUpdateMetadata([metadata('arm64'), metadata('x64', '2.0.0')]),
      /different versions/
    )
    assert.throws(() => mergeUpdateMetadata([metadata('arm64'), metadata('arm64')]), /x64/)
  })
})
