import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import { localAccounts } from './database'
import { currentUser } from './supabase/auth'
import { db, must } from './supabase/client'
import { getSettings, updateSettings, type LocalPlan } from './settings'

export type DbUser = {
  id: string
  email?: string
  name?: string
  photo?: string
  firstSeenAt: string
  lastActiveAt: string
  sessionCount: number
  githubLogin?: string
  cursorConnected: boolean
  platform?: string
  tokensSaved: number
}

export type DbUserProfile = {
  username: string
  roles: string[]
  company?: string
  industry?: string
  experience?: string
  goals?: string
  preferredStyle?: string
  timezone?: string
  tokensSaved?: number
}

export type DbUserPlan = {
  planId: 'free' | 'pro'
  planName: string
  priceUsd: number
  openRouterBudgetUsd: number
  status: 'active'
  selectedAt?: string
  usage: {
    periodKey: string
    openRouterSpendUsd: number
    promptTokens: number
    completionTokens: number
    askCount: number
  }
}

export type DbUsageLog = {
  id: string
  at?: string
  source: string
  openRouterSpendUsd: number
  promptTokens: number
  completionTokens: number
  askCount: number
}

export type PresenceStats = {
  activeLast5m: number
  activeLast24h: number
  users: number
}

export function getActiveUserId(): string | undefined {
  return currentUser()?.id
}

export function requireActiveUserId(): string {
  const id = getActiveUserId()
  if (!id) {
    throw new Error('Sign in to continue.')
  }
  return id
}

type AccountRow = {
  user_id: string
  first_seen_at: string
  last_active_at: string
  session_count: number
  github_login: string | null
  cursor_connected: boolean
  platform: string | null
  tokens_saved: number | string
}

/** Records a sign-in for the person Supabase says is signed in. */
export async function setAuthSession(): Promise<DbUser> {
  const user = currentUser()
  if (!user) throw new Error('Sign in to continue.')
  if (localAccounts()) {
    const at = new Date().toISOString()
    if (!getSettings().plan) mirrorLocalPlan(localPlan())
    return {
      id: user.id,
      name: user.name,
      firstSeenAt: at,
      lastActiveAt: at,
      sessionCount: 1,
      cursorConnected: false,
      platform: process.platform,
      tokensSaved: 0
    }
  }
  const row = must<AccountRow>(await db().rpc('start_session', { p_platform: process.platform }))
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    photo: user.avatar,
    firstSeenAt: row.first_seen_at,
    lastActiveAt: row.last_active_at,
    sessionCount: row.session_count,
    githubLogin: row.github_login || undefined,
    cursorConnected: row.cursor_connected,
    platform: row.platform || undefined,
    tokensSaved: Number(row.tokens_saved) || 0
  }
}

export async function trackPresence(input: {
  github?: string | null
  cursor?: boolean
  platform?: string | null
}): Promise<void> {
  requireActiveUserId()
  if (localAccounts()) return
  must(
    await db().rpc('track_presence', {
      p_github: input.github ?? null,
      p_cursor: input.cursor ?? null,
      p_platform: input.platform ?? null
    })
  )
}

type ProfileRow = {
  username: string
  roles: string[] | null
  company: string | null
  industry: string | null
  experience: string | null
  goals: string | null
  preferred_style: string | null
  timezone: string | null
}

export async function getUserProfile(): Promise<DbUserProfile | null> {
  requireActiveUserId()
  if (localAccounts()) return readLocalProfile()
  const [profile, account] = await Promise.all([
    db()
      .from('user_profiles')
      .select('username, roles, company, industry, experience, goals, preferred_style, timezone')
      .maybeSingle(),
    db().from('accounts').select('tokens_saved').maybeSingle()
  ])
  const row = must<ProfileRow | null>(profile)
  const tokens = must<{ tokens_saved: number | string } | null>(account)
  if (!row) return null
  return {
    username: row.username,
    roles: row.roles || [],
    company: row.company || undefined,
    industry: row.industry || undefined,
    experience: row.experience || undefined,
    goals: row.goals || undefined,
    preferredStyle: row.preferred_style || undefined,
    timezone: row.timezone || undefined,
    tokensSaved: Number(tokens?.tokens_saved) || 0
  }
}

export async function saveUserProfile(profile: DbUserProfile): Promise<DbUserProfile> {
  const uid = requireActiveUserId()
  const normalized = {
    username: profile.username.trim().slice(0, 60),
    roles: profile.roles.slice(0, 2),
    company: profile.company?.trim().slice(0, 120) || null,
    industry: profile.industry?.trim().slice(0, 120) || null,
    experience: profile.experience?.trim().slice(0, 500) || null,
    goals: profile.goals?.trim().slice(0, 500) || null,
    preferredStyle: profile.preferredStyle?.trim().slice(0, 300) || null,
    timezone:
      profile.timezone?.trim().slice(0, 80) || Intl.DateTimeFormat().resolvedOptions().timeZone
  }
  if (localAccounts()) {
    writeLocalProfile({
      username: normalized.username,
      roles: normalized.roles,
      company: normalized.company || undefined,
      industry: normalized.industry || undefined,
      experience: normalized.experience || undefined,
      goals: normalized.goals || undefined,
      preferredStyle: normalized.preferredStyle || undefined,
      timezone: normalized.timezone || undefined
    })
  } else {
    must(
      await db().from('user_profiles').upsert({
        user_id: uid,
        username: normalized.username,
        roles: normalized.roles,
        company: normalized.company,
        industry: normalized.industry,
        experience: normalized.experience,
        goals: normalized.goals,
        preferred_style: normalized.preferredStyle,
        timezone: normalized.timezone,
        updated_at: new Date().toISOString()
      })
    )
  }
  updateSettings({
    userProfileContext: formatProfileContext({
      username: normalized.username,
      roles: normalized.roles,
      company: normalized.company || undefined,
      industry: normalized.industry || undefined,
      experience: normalized.experience || undefined,
      goals: normalized.goals || undefined,
      preferredStyle: normalized.preferredStyle || undefined,
      timezone: normalized.timezone || undefined
    })
  })
  return (await getUserProfile())!
}

export async function syncTokensSaved(localTokensSaved: number): Promise<number> {
  requireActiveUserId()
  const local = Math.max(0, Math.floor(localTokensSaved || 0))
  if (localAccounts()) return local
  const total = must<number | string>(await db().rpc('sync_tokens_saved', { p_tokens: local }))
  return Number(total ?? local)
}

type PlanRow = {
  plan_id: 'free' | 'pro'
  plan_name: string
  price_usd: number | string
  openrouter_budget_usd: number | string
  selected_at: string | null
  period_key: string
  openrouter_spend_usd: number | string
  prompt_tokens: number | string
  completion_tokens: number | string
  ask_count: number
}

function mapPlan(row: PlanRow): DbUserPlan {
  const periodKey = currentPeriodKey()
  const usage =
    row.period_key === periodKey
      ? {
          periodKey: row.period_key,
          openRouterSpendUsd: Number(row.openrouter_spend_usd) || 0,
          promptTokens: Number(row.prompt_tokens) || 0,
          completionTokens: Number(row.completion_tokens) || 0,
          askCount: Number(row.ask_count) || 0
        }
      : emptyUsage(periodKey)
  return {
    planId: row.plan_id,
    planName: row.plan_name,
    priceUsd: Number(row.price_usd) || 0,
    openRouterBudgetUsd: Number(row.openrouter_budget_usd) || 9,
    status: 'active',
    selectedAt: row.selected_at || undefined,
    usage
  }
}

function mirrorPlan(plan: DbUserPlan): void {
  mirrorLocalPlan({
    planId: plan.planId,
    planName: plan.planName,
    priceUsd: plan.priceUsd,
    openRouterBudgetUsd: plan.openRouterBudgetUsd,
    status: 'active',
    openRouterSpendUsd: plan.usage.openRouterSpendUsd,
    promptTokens: plan.usage.promptTokens,
    completionTokens: plan.usage.completionTokens,
    askCount: plan.usage.askCount,
    periodKey: plan.usage.periodKey
  })
}

export async function getUserPlan(): Promise<DbUserPlan | null> {
  requireActiveUserId()
  if (localAccounts()) return fromLocalPlan(getSettings().plan ?? localPlan())
  const row = must<PlanRow | null>(await db().from('user_plans').select('*').maybeSingle())
  return row ? mapPlan(row) : null
}

/** The server sets the plan's price and budget; Rowe only says which plan. */
export async function saveUserPlan(planId: 'free' | 'pro'): Promise<DbUserPlan> {
  requireActiveUserId()
  if (localAccounts()) {
    const plan = getSettings().plan ?? localPlan()
    mirrorLocalPlan(plan)
    return fromLocalPlan(plan)
  }
  const row = must<PlanRow>(await db().rpc('select_plan', { p_plan_id: planId }))
  const plan = mapPlan(row)
  mirrorPlan(plan)
  return plan
}

/**
 * Adds one ask's usage to this month's totals on the server, then mirrors the
 * server's totals into local settings so budget checks work offline.
 */
export async function syncUsageFromLocal(entry: {
  openRouterSpendUsd?: number
  promptTokens?: number
  completionTokens?: number
  askCount?: number
  source?: string
}): Promise<DbUserPlan | null> {
  if (!getActiveUserId()) return null
  // Self-hosted: local settings already count usage, and there is no shared budget.
  if (localAccounts()) return fromLocalPlan(getSettings().plan ?? localPlan())
  const row = must<PlanRow | null>(
    await db().rpc('record_usage', {
      p_source: (entry.source ?? 'app').slice(0, 40),
      p_spend_usd: Math.max(0, entry.openRouterSpendUsd ?? 0),
      p_prompt_tokens: Math.max(0, Math.floor(entry.promptTokens ?? 0)),
      p_completion_tokens: Math.max(0, Math.floor(entry.completionTokens ?? 0)),
      p_ask_count: Math.max(0, Math.floor(entry.askCount ?? 0))
    })
  )
  if (!row || !row.plan_id) return null
  const plan = mapPlan(row)
  mirrorPlan(plan)
  return plan
}

export async function listUsageLogs(limitCount = 20): Promise<DbUsageLog[]> {
  requireActiveUserId()
  if (localAccounts()) return []
  const rows = must<
    Array<{
      id: string
      at: string
      source: string
      openrouter_spend_usd: number | string
      prompt_tokens: number
      completion_tokens: number
      ask_count: number
    }>
  >(
    await db()
      .from('usage_logs')
      .select('id, at, source, openrouter_spend_usd, prompt_tokens, completion_tokens, ask_count')
      .order('at', { ascending: false })
      .limit(Math.min(100, Math.max(1, limitCount)))
  )
  return rows.map((row) => ({
    id: row.id,
    at: row.at,
    source: row.source,
    openRouterSpendUsd: Number(row.openrouter_spend_usd) || 0,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    askCount: row.ask_count
  }))
}

export async function trackEvent(
  name: string,
  payload?: Record<string, string | boolean>
): Promise<void> {
  requireActiveUserId()
  if (localAccounts()) return
  must(
    await db()
      .from('user_events')
      .insert({ name: name.slice(0, 80), payload: payload ?? {} })
  )
}

export async function readPresenceStats(): Promise<PresenceStats> {
  requireActiveUserId()
  if (localAccounts()) return { activeLast5m: 1, activeLast24h: 1, users: 1 }
  const rows = must<Array<{ active_last_5m: number; active_last_24h: number; users: number }>>(
    await db().rpc('presence_stats')
  )
  const row = rows?.[0]
  return {
    activeLast5m: row?.active_last_5m ?? 0,
    activeLast24h: row?.active_last_24h ?? 0,
    users: row?.users ?? 0
  }
}

function mirrorLocalPlan(plan: LocalPlan): void {
  updateSettings({ plan })
}

function currentPeriodKey(date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

function emptyUsage(periodKey = currentPeriodKey()): DbUserPlan['usage'] {
  return {
    periodKey,
    openRouterSpendUsd: 0,
    promptTokens: 0,
    completionTokens: 0,
    askCount: 0
  }
}

function formatProfileContext(profile: DbUserProfile): string {
  return [
    `Username: ${profile.username}`,
    `Roles: ${profile.roles.slice(0, 2).join(', ')}`,
    profile.company && `Company: ${profile.company}`,
    profile.industry && `Industry: ${profile.industry}`,
    profile.experience && `Experience: ${profile.experience}`,
    profile.goals && `Goals: ${profile.goals}`,
    profile.preferredStyle && `Preferred response style: ${profile.preferredStyle}`,
    profile.timezone && `Timezone: ${profile.timezone}`
  ]
    .filter(Boolean)
    .join('\n')
}

// ---------------------------------------------------------------------------
// Self-hosted mode (Postgres or SQLite): one local person, no shared budget.
// ---------------------------------------------------------------------------

/** You pay your own AI provider directly, so the self-hosted plan has no cap. */
const SELF_HOSTED_BUDGET_USD = 1_000_000

function localPlan(): LocalPlan {
  return {
    planId: 'free',
    planName: 'Self-hosted',
    priceUsd: 0,
    openRouterBudgetUsd: SELF_HOSTED_BUDGET_USD,
    status: 'active',
    openRouterSpendUsd: 0,
    promptTokens: 0,
    completionTokens: 0,
    askCount: 0,
    periodKey: currentPeriodKey()
  }
}

function fromLocalPlan(plan: LocalPlan): DbUserPlan {
  const periodKey = currentPeriodKey()
  return {
    planId: plan.planId,
    planName: plan.planName,
    priceUsd: plan.priceUsd,
    openRouterBudgetUsd: plan.openRouterBudgetUsd,
    status: 'active',
    usage:
      plan.periodKey === periodKey
        ? {
            periodKey,
            openRouterSpendUsd: plan.openRouterSpendUsd,
            promptTokens: plan.promptTokens,
            completionTokens: plan.completionTokens,
            askCount: plan.askCount
          }
        : emptyUsage(periodKey)
  }
}

function localProfilePath(): string {
  return join(app.getPath('userData'), 'local-profile.json')
}

function readLocalProfile(): DbUserProfile | null {
  const path = localProfilePath()
  if (!existsSync(path)) return null
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as DbUserProfile
    return typeof data.username === 'string' && Array.isArray(data.roles) ? data : null
  } catch {
    return null
  }
}

function writeLocalProfile(profile: DbUserProfile): void {
  writeFileSync(localProfilePath(), JSON.stringify(profile, null, 2), { mode: 0o600 })
}
