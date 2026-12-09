import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import YAML from 'yaml'

export function mergeUpdateMetadata(inputs) {
  if (inputs.length < 2) throw new Error('Both Mac architectures must provide update metadata')
  const version = inputs[0].version
  const files = new Map()
  for (const input of inputs) {
    if (input.version !== version) throw new Error('Cannot merge metadata for different versions')
    if (!Array.isArray(input.files) || !input.files.length)
      throw new Error('Update files are missing')
    for (const file of input.files) {
      if (!file.url || !file.sha512 || !file.size)
        throw new Error('Update file is missing its integrity metadata')
      if (files.has(file.url) && files.get(file.url).sha512 !== file.sha512)
        throw new Error('Conflicting update hashes')
      files.set(file.url, file)
    }
  }
  for (const arch of ['arm64', 'x64']) {
    if (![...files.keys()].some((url) => url.includes(arch) && url.endsWith('.zip')))
      throw new Error(`${arch} update ZIP is missing`)
  }
  return { ...inputs[0], files: [...files.values()] }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [destination, ...sources] = process.argv.slice(2)
  if (!destination)
    throw new Error('Usage: merge-update-metadata.mjs <destination> <arm64.yml> <x64.yml>')
  const result = mergeUpdateMetadata(sources.map((path) => YAML.parse(readFileSync(path, 'utf8'))))
  writeFileSync(destination, YAML.stringify(result))
  console.log(`Merged ${result.files.length} update assets for ${result.version}`)
}
