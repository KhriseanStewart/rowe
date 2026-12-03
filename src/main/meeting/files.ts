import { basename } from 'path'
import { readFileSync, statSync } from 'fs'

const TEXT_EXT =
  /\.(txt|md|markdown|json|csv|tsv|log|ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|swift|css|html|xml|yaml|yml|toml|ini|env|sql)$/i

/** Inline uploaded meeting context files with a character budget. */
export function buildMeetingFileContext(paths: string[], budget = 10_000): string {
  if (!paths.length) {
    return ''
  }
  const parts: string[] = ['Uploaded context files:']
  let left = budget

  for (const path of paths.slice(0, 12)) {
    if (left <= 0) {
      break
    }
    try {
      const stats = statSync(path)
      const name = basename(path)
      if (stats.isDirectory()) {
        const line = `- folder: ${name} (${path})`
        parts.push(line)
        left -= line.length
        continue
      }
      if (!TEXT_EXT.test(name) || stats.size > 400_000) {
        const line = `- file: ${name} (${Math.round(stats.size / 1024)} KB, not inlined)`
        parts.push(line)
        left -= line.length
        continue
      }
      const text = readFileSync(path, 'utf8').slice(0, Math.min(3500, left))
      const block = `- file: ${name}\n\`\`\`\n${text}\n\`\`\``
      parts.push(block)
      left -= block.length
    } catch {
      parts.push(`- file: ${basename(path)} (unreadable)`)
    }
  }

  return parts.join('\n')
}
