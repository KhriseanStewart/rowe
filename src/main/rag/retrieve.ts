import { ragStore } from './db'
import { embedQuery } from './embeddings'
import type { ProjectFileRow, SearchHit } from './store/types'
import { requireActiveUserId } from '../users'

export type RetrievedChunk = {
  id: string
  projectId: string
  projectName: string
  path: string
  language: string | null
  symbol: string | null
  startLine: number | null
  endLine: number | null
  content: string
  score: number
}

type HitRow = RetrievedChunk & {
  documentId: string
  chunkIndex: number
}

function toHit(row: SearchHit): HitRow {
  return {
    id: row.id,
    documentId: row.document_id,
    chunkIndex: row.chunk_index,
    projectId: row.project_id,
    projectName: row.project_name,
    path: row.path,
    language: row.language,
    symbol: row.symbol,
    startLine: row.start_line,
    endLine: row.end_line,
    content: row.content,
    score: Number(row.score) || 0
  }
}

async function projectFiles(projectIds: string[]): Promise<ProjectFileRow[]> {
  return (await ragStore()).projectFiles(projectIds)
}

const STOPWORDS = new Set([
  'a',
  'about',
  'across',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'can',
  'code',
  'codebase',
  'contents',
  'correctly',
  'do',
  'does',
  'file',
  'files',
  'for',
  'from',
  'function',
  'how',
  'i',
  'in',
  'inside',
  'into',
  'is',
  'it',
  'line',
  'lines',
  'me',
  'my',
  'of',
  'on',
  'or',
  'please',
  'project',
  'projects',
  'repo',
  'repos',
  'repository',
  'setup',
  'show',
  'the',
  'their',
  'these',
  'this',
  'those',
  'to',
  'what',
  'whats',
  'which',
  'with',
  'you',
  'why',
  'using',
  'source',
  'sources'
])

const NOISE_PATH =
  /(^|\/)(linux|windows|macos|ios|android|windows\/runner|linux\/flutter)\/|\.(lock|map|pbxproj|xcconfig|cmake|gradle)$/i

const LANGUAGE_HINTS: Array<{ re: RegExp; langs: string[]; exts: string[] }> = [
  {
    re: /\bpython\b|\.py\b|\bpip\b|\bdjango\b|\bflask\b|\bfastapi\b/i,
    langs: ['py'],
    exts: ['.py']
  },
  {
    re: /\btypescript\b|\.tsx?\b|\bnode\.?js\b|\breact\b|\bexpress\b/i,
    langs: ['ts', 'tsx', 'js', 'jsx'],
    exts: ['.ts', '.tsx', '.js', '.jsx']
  },
  {
    re: /\bjavascript\b|\.jsx?\b/i,
    langs: ['js', 'jsx', 'mjs', 'cjs'],
    exts: ['.js', '.jsx', '.mjs', '.cjs']
  },
  { re: /\bdart\b|\bflutter\b|\.dart\b/i, langs: ['dart'], exts: ['.dart'] },
  { re: /\bgo\b|\bgolang\b|\.go\b/i, langs: ['go'], exts: ['.go'] },
  { re: /\brust\b|\.rs\b/i, langs: ['rs'], exts: ['.rs'] }
]

const OVERVIEW =
  /\b(what('?s| is)? (in|inside)|contents|overview|summar(y|ize)|list (the )?(files|repos|projects)|what does .{0,40} (do|contain))\b/i
const PATH_RE =
  /(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]+|[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|rb|php|cs|cpp|cc|h|hpp|css|scss|json|md|sql|yml|yaml|toml|vue|svelte|dart)/g
const LINE_RE = /\b(?:line|lines|l)\s*[:#]?\s*(\d+)(?:\s*[-–]\s*(\d+))?\b|:(\d+)(?:-(\d+))?\b/gi
const IDENT_RE =
  /\b[A-Z][A-Za-z0-9]{2,}\b|\b[a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+\b|\b[a-z][a-z0-9_]{3,}\b/g

export async function projectCatalog(projectIds: string[]): Promise<string> {
  requireActiveUserId()
  if (!projectIds.length) return ''
  const rows = await projectFiles(projectIds)
  const projects = new Map<string, { source: string; files: number; paths: string[] }>()
  for (const row of rows) {
    const current = projects.get(row.project_name) ?? {
      source: row.source_type,
      files: row.files,
      paths: []
    }
    if (row.path) current.paths.push(row.path)
    projects.set(row.project_name, current)
  }
  return [...projects.entries()]
    .map(([name, project]) => {
      const tree = project.paths.slice(0, 80).join('\n')
      const extra = project.paths.length > 80 ? `\n… ${project.paths.length - 80} more files` : ''
      return `Project ${name} (${project.source}, ${project.files} indexed files):\n${tree}${extra}`
    })
    .join('\n\n')
}

/** First-pass brief: folder trees + package/manifest snippets from selected projects. */
export async function projectReferenceBrief(projectIds: string[]): Promise<string> {
  if (!projectIds.length) return ''
  const catalog = await projectCatalog(projectIds)
  const manifests = (await (await ragStore()).projectManifests(projectIds)).map((row) => ({
    projectName: row.project_name,
    path: row.path,
    content: row.content
  }))
  const packageBlock = manifests
    .map((row) => {
      const body = row.content.trim().slice(0, 1800)
      return `<manifest project="${row.projectName}" path="${row.path}">\n${body}\n</manifest>`
    })
    .join('\n\n')

  return [
    catalog ? `Folder / filing structure from the user's reference projects:\n${catalog}` : '',
    packageBlock ? `Packages and lockfiles the user has used before:\n${packageBlock}` : ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

export async function searchRag(input: {
  question: string
  projectIds: string[]
  limit?: number
}): Promise<RetrievedChunk[]> {
  requireActiveUserId()
  if (!input.question.trim() || !input.projectIds.length) {
    return []
  }

  const limit = Math.min(input.limit || 12, 20)
  const names = await projectNames(input.projectIds)
  const hints = parseQuestion(input.question, names)
  const lexical = await keywordSearch(input.projectIds, hints, 40)
  const byPath = hints.paths.length
    ? await pathSearch(input.projectIds, hints.paths, hints.lineStart, hints.lineEnd, 20)
    : []
  const vector = await vectorSearch(input.question, input.projectIds, 40)
  const fused = reciprocalRankFusion([lexical, byPath, vector], 60)
  const expanded = await expandNeighbors(
    fused.filter((hit) => Number(hit.score) >= 0.4).slice(0, 6),
    input.projectIds
  )
  const ranked = diversifyByProject(
    rerank([...fused, ...expanded], hints).filter((hit) => isUsefulHit(hit, hints)),
    limit
  )

  if (OVERVIEW.test(input.question)) {
    const overview = await overviewSearch(input.projectIds, limit)
    return decorate(dedupeHits([...ranked, ...overview]).slice(0, limit))
  }

  return decorate(dedupeHits(ranked).slice(0, limit))
}

function parseQuestion(
  question: string,
  projectNames: string[]
): {
  keywords: string[]
  paths: string[]
  symbols: string[]
  languages: string[]
  mentionedProjects: string[]
  lineStart: number | null
  lineEnd: number | null
} {
  const paths = [...question.matchAll(PATH_RE)].map((match) => match[0])
  let lineStart: number | null = null
  let lineEnd: number | null = null
  for (const match of question.matchAll(LINE_RE)) {
    lineStart = Number(match[1] || match[3])
    lineEnd = match[2] || match[4] ? Number(match[2] || match[4]) : lineStart
  }

  const lower = question.toLowerCase()
  const mentionedProjects = projectNames.filter((name) => {
    const needle = name.toLowerCase()
    return lower.includes(needle) || lower.includes(needle.replace(/[-_]/g, ' '))
  })
  // Only boost project-name tokens when the user actually named that project.
  const extra = mentionedProjects.flatMap((name) =>
    name
      .split(/[-_/\s]+/g)
      .map((part) => part.toLowerCase())
      .filter((part) => part.length >= 4)
  )

  const tokens = `${question} ${extra.join(' ')}`
    .toLowerCase()
    .split(/[^a-z0-9_]+/g)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token) && !/^\d+$/.test(token))
    .flatMap(expandStem)
  const symbols = [...question.matchAll(IDENT_RE)]
    .map((match) => match[0])
    .filter((token) => !STOPWORDS.has(token.toLowerCase()))
  const languages = LANGUAGE_HINTS.filter((hint) => hint.re.test(question)).flatMap(
    (hint) => hint.langs
  )

  return {
    keywords: [...new Set(tokens)].slice(0, 20),
    paths: [...new Set(paths)].slice(0, 12),
    symbols: [...new Set(symbols)].slice(0, 12),
    languages: [...new Set(languages)],
    mentionedProjects,
    lineStart,
    lineEnd
  }
}

async function projectNames(projectIds: string[]): Promise<string[]> {
  return (await ragStore()).projectNames(projectIds)
}

function expandStem(token: string): string[] {
  const variants = [token]
  if (token.endsWith('ies') && token.length > 5) variants.push(`${token.slice(0, -3)}y`)
  else if (token.endsWith('ing') && token.length > 5) variants.push(token.slice(0, -3))
  else if (token.endsWith('ers') && token.length > 5)
    variants.push(token.slice(0, -1), token.slice(0, -3))
  else if (token.endsWith('es') && token.length > 4)
    variants.push(token.slice(0, -2), token.slice(0, -1))
  else if (token.endsWith('s') && token.length > 3 && !token.endsWith('ss'))
    variants.push(token.slice(0, -1))
  return variants
}

async function keywordSearch(
  projectIds: string[],
  hints: ReturnType<typeof parseQuestion>,
  limit: number
): Promise<HitRow[]> {
  const tsquery = hints.keywords.map(escapeTs).filter(Boolean).join(' | ')
  if (!tsquery && !hints.paths.length && !hints.symbols.length) return []
  const like = [...hints.keywords, ...hints.symbols, ...hints.paths.map(fileName)].map(
    (word) => `%${word}%`
  )
  const pathLike = hints.paths.map((path) => `%${path}%`)
  const rows = await (
    await ragStore()
  ).searchKeyword({
    tsquery,
    terms: hints.keywords,
    projectIds,
    limit,
    like: like.length ? like : ['%___none___%'],
    pathLike,
    symbols: hints.symbols,
    lineStart: hints.lineStart,
    lineEnd: hints.lineEnd ?? hints.lineStart
  })
  return rows.map(toHit)
}

async function vectorSearch(
  question: string,
  projectIds: string[],
  limit: number
): Promise<HitRow[]> {
  let query: number[] | null = null
  try {
    query = await embedQuery(question)
  } catch {
    return []
  }
  if (!query?.length) return []

  return (await (await ragStore()).searchVector(query, projectIds, limit)).map(toHit)
}

async function pathSearch(
  projectIds: string[],
  paths: string[],
  lineStart: number | null,
  lineEnd: number | null,
  limit: number
): Promise<HitRow[]> {
  const rows = await (
    await ragStore()
  ).searchPaths({
    projectIds,
    paths: paths.map((path) => `%${path}%`),
    names: paths.map((path) => `%${fileName(path)}%`),
    limit,
    lineStart,
    lineEnd: lineEnd ?? lineStart
  })
  return rows.map(toHit)
}

export function reciprocalRankFusion(lists: HitRow[][], k = 60): HitRow[] {
  const scores = new Map<string, { hit: HitRow; score: number }>()
  for (const list of lists) {
    list.forEach((hit, index) => {
      const add = 1 / (k + index + 1)
      const current = scores.get(hit.id)
      if (current) {
        current.score += add
        current.hit.score = Math.max(Number(current.hit.score) || 0, Number(hit.score) || 0)
      } else {
        scores.set(hit.id, { hit: { ...hit, score: Number(hit.score) || 0 }, score: add })
      }
    })
  }
  return [...scores.values()]
    .map(({ hit, score }) => ({ ...hit, score: score + (Number(hit.score) || 0) * 0.05 }))
    .sort((a, b) => b.score - a.score)
}

function rerank(hits: HitRow[], hints: ReturnType<typeof parseQuestion>): HitRow[] {
  return hits
    .map((hit) => {
      let score = Number(hit.score) || 0
      if (NOISE_PATH.test(hit.path)) score -= 2.5
      if (hints.paths.some((path) => hit.path.endsWith(path) || hit.path.includes(path))) score += 2
      if (hints.symbols.some((symbol) => hit.symbol === symbol || hit.content.includes(symbol))) {
        score += 1.5
      }
      if (
        hints.lineStart != null &&
        hit.startLine != null &&
        hit.endLine != null &&
        hit.startLine <= (hints.lineEnd ?? hints.lineStart) &&
        hit.endLine >= hints.lineStart
      ) {
        score += 2.5
      }
      if (hints.languages.length) {
        const lang = (hit.language || extOf(hit.path)).toLowerCase()
        if (hints.languages.includes(lang)) score += 2.8
        else score -= 1.8
      }
      if (
        hints.mentionedProjects.length &&
        hints.mentionedProjects.some((name) => name === hit.projectName)
      ) {
        score += 2
      }
      return { ...hit, score }
    })
    .sort((a, b) => b.score - a.score)
}

function isUsefulHit(hit: HitRow, hints: ReturnType<typeof parseQuestion>): boolean {
  if (hit.id.startsWith('tree:')) return true
  if (NOISE_PATH.test(hit.path)) return false
  const score = Number(hit.score) || 0
  if (score < 0.55) return false
  if (hints.languages.length) {
    const lang = (hit.language || extOf(hit.path)).toLowerCase()
    // Keep a mismatch only if it is an unusually strong hit.
    if (!hints.languages.includes(lang) && score < 2.2) return false
  }
  return true
}

function diversifyByProject(hits: HitRow[], limit: number): HitRow[] {
  const perProject = new Map<string, number>()
  const result: HitRow[] = []
  for (const hit of hits) {
    const used = perProject.get(hit.projectId) || 0
    if (used >= 4) continue
    perProject.set(hit.projectId, used + 1)
    result.push(hit)
    if (result.length >= limit) break
  }
  return result
}

function extOf(path: string): string {
  const name = path.split('/').pop() || path
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : ''
}

async function expandNeighbors(hits: HitRow[], projectIds: string[]): Promise<HitRow[]> {
  if (!hits.length) return []
  const keys = hits.slice(0, 10)
  const neighbors = (
    await (
      await ragStore()
    ).chunkNeighbors({
      projectIds,
      documentIds: keys.map((hit) => hit.documentId),
      from: keys.map((hit) => Math.max(0, hit.chunkIndex - 1)),
      to: keys.map((hit) => hit.chunkIndex + 1)
    })
  ).map(toHit)
  return dedupeHits([...hits, ...neighbors])
}

async function overviewSearch(projectIds: string[], limit: number): Promise<HitRow[]> {
  const files = await projectFiles(projectIds)
  const trees = new Map<string, { name: string; paths: string[] }>()
  for (const row of files) {
    const current = trees.get(row.project_id) ?? { name: row.project_name, paths: [] }
    if (row.path) current.paths.push(row.path)
    trees.set(row.project_id, current)
  }

  const listing: HitRow[] = [...trees.entries()].map(([projectId, project]) => ({
    id: `tree:${projectId}`,
    documentId: projectId,
    chunkIndex: 0,
    projectId,
    projectName: project.name,
    path: 'FILES.md',
    language: 'md',
    symbol: null,
    startLine: 1,
    endLine: project.paths.length,
    content: `${project.name} files:\n${project.paths
      .map((path, index) => `${String(index + 1).padStart(4, ' ')}| ${path}`)
      .join('\n')}`,
    score: 0.8
  }))

  const readme = (await (await ragStore()).projectIntros(projectIds)).map(toHit)

  return [...readme, ...listing].slice(0, limit)
}

function decorate(chunks: HitRow[]): RetrievedChunk[] {
  return chunks.map((chunk) => ({
    id: chunk.id,
    projectId: chunk.projectId,
    projectName: chunk.projectName,
    path: chunk.path,
    language: chunk.language,
    symbol: chunk.symbol,
    startLine: chunk.startLine,
    endLine: chunk.endLine,
    content: withLineNumbers(chunk.content, chunk.startLine ?? 1),
    score: Number(chunk.score) || 0
  }))
}

function withLineNumbers(content: string, startLine: number): string {
  if (/^\s*\d+\| /.test(content)) return content
  return content
    .split('\n')
    .map((line, index) => `${String(startLine + index).padStart(4, ' ')}| ${line}`)
    .join('\n')
}

function dedupeHits(chunks: HitRow[]): HitRow[] {
  const seen = new Set<string>()
  const result: HitRow[] = []
  for (const chunk of chunks) {
    const key = chunk.id.startsWith('tree:')
      ? chunk.id
      : `${chunk.projectId}:${chunk.path}:${chunk.startLine}:${chunk.endLine}`
    if (seen.has(key) || seen.has(chunk.id)) continue
    seen.add(key)
    seen.add(chunk.id)
    result.push(chunk)
  }
  return result
}

function fileName(path: string): string {
  return path.split('/').pop() || path
}

function escapeTs(token: string): string {
  return token.replace(/[^a-z0-9_]/g, '')
}
