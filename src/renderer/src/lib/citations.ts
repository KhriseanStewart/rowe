// Citation parsing helpers shared by the chat UI (kept out of component files so
// React fast refresh works on them).

export type ChatCitation = {
  projectName: string
  path: string
  startLine: number | null
  endLine: number | null
  content?: string
}

export function uniqueCitations(citations: ChatCitation[]): Array<ChatCitation & { n: number }> {
  const seen = new Set<string>()
  const result: Array<ChatCitation & { n: number }> = []
  citations.forEach((citation, index) => {
    const key = `${citation.projectName}/${citation.path}:${citation.startLine ?? ''}-${citation.endLine ?? ''}`
    if (seen.has(key)) {
      return
    }
    seen.add(key)
    result.push({ ...citation, n: index + 1 })
  })
  return result.slice(0, 16)
}

export function splitMessageSources(text: string): { body: string; citations: ChatCitation[] } {
  const match = text.match(/\n+Sources:\s*\n/i)
  if (!match || match.index == null) {
    return { body: text, citations: [] }
  }
  const body = text.slice(0, match.index).trimEnd()
  const rest = text.slice(match.index + match[0].length)
  const citations: ChatCitation[] = []
  for (const line of rest.split('\n')) {
    const parsed =
      line.trim().match(/^\[(\d+)\]\s+([^/\]]+)\/(.+):(\d+)-(\d+)\s*$/) ||
      line.trim().match(/^\[([^/\]]+)\/(.+):(\d+)-(\d+)\]\s*$/)
    if (!parsed) {
      continue
    }
    if (parsed.length === 6) {
      citations.push({
        projectName: parsed[2],
        path: parsed[3],
        startLine: Number(parsed[4]),
        endLine: Number(parsed[5])
      })
      continue
    }
    citations.push({
      projectName: parsed[1],
      path: parsed[2],
      startLine: Number(parsed[3]),
      endLine: Number(parsed[4])
    })
  }
  return { body, citations }
}
