import { readScopedStorage, writeScopedStorage } from './storageNamespace'

/**
 * Running total of the tokens agents spent inside Alethe. The cost store only knows the sessions
 * open right now; the ledger remembers every session it has seen, so the total keeps growing after
 * a pane closes. Each session counts once: a resumed session only adds what it spent since.
 */

export type LedgerSession = { agent: string; tokens: number; costUsd: number; lastDay: string }

export type TokenLedger = {
  sessions: Record<string, LedgerSession>
  /** Tokens and cost spent per local day (YYYY-MM-DD), last 60 days. */
  days: Record<string, { tokens: number; costUsd: number }>
  /** Totals of sessions dropped from `sessions` to bound its size. */
  retired: { tokens: number; costUsd: number; byAgent: Record<string, number> }
}

export type LedgerObservation = {
  agent: string
  sessionId: string
  totalTokens: number
  costUsd: number | null
}

export type LedgerSummary = {
  total: number
  costUsd: number
  today: number
  todayCostUsd: number
  byAgent: Array<{ agent: string; total: number }>
}

const STORAGE_KEY = 'tokenLedger'
const MAX_SESSIONS = 4000
const MAX_DAYS = 60

export function emptyLedger(): TokenLedger {
  return { sessions: {}, days: {}, retired: { tokens: 0, costUsd: 0, byAgent: {} } }
}

export function localDay(at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

const finite = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0

export function recordObservations(
  ledger: TokenLedger,
  observations: readonly LedgerObservation[],
  day: string = localDay(),
): TokenLedger {
  let changed = false
  const sessions = { ...ledger.sessions }
  const days = { ...ledger.days }
  for (const obs of observations) {
    if (!obs.sessionId) continue
    const key = `${obs.agent}:${obs.sessionId}`
    const tokens = finite(obs.totalTokens)
    const cost = finite(obs.costUsd)
    const prev = sessions[key]
    const addTokens = Math.max(0, tokens - (prev?.tokens ?? 0))
    const addCost = Math.max(0, cost - (prev?.costUsd ?? 0))
    if (!addTokens && !addCost && prev) continue
    changed = true
    sessions[key] = {
      agent: obs.agent,
      tokens: Math.max(tokens, prev?.tokens ?? 0),
      costUsd: Math.max(cost, prev?.costUsd ?? 0),
      lastDay: day,
    }
    const bucket = days[day] ?? { tokens: 0, costUsd: 0 }
    days[day] = { tokens: bucket.tokens + addTokens, costUsd: bucket.costUsd + addCost }
  }
  if (!changed) return ledger

  const retired = {
    ...ledger.retired,
    byAgent: { ...ledger.retired.byAgent },
  }
  const keys = Object.keys(sessions)
  if (keys.length > MAX_SESSIONS) {
    keys
      .sort((a, b) => sessions[a].lastDay.localeCompare(sessions[b].lastDay))
      .slice(0, keys.length - MAX_SESSIONS)
      .forEach((key) => {
        const s = sessions[key]
        retired.tokens += s.tokens
        retired.costUsd += s.costUsd
        retired.byAgent[s.agent] = (retired.byAgent[s.agent] ?? 0) + s.tokens
        delete sessions[key]
      })
  }
  const dayKeys = Object.keys(days).sort()
  for (const old of dayKeys.slice(0, Math.max(0, dayKeys.length - MAX_DAYS))) delete days[old]

  return { sessions, days, retired }
}

export function summarizeLedger(ledger: TokenLedger, day: string = localDay()): LedgerSummary {
  const byAgent: Record<string, number> = { ...ledger.retired.byAgent }
  let total = ledger.retired.tokens
  let costUsd = ledger.retired.costUsd
  for (const s of Object.values(ledger.sessions)) {
    total += s.tokens
    costUsd += s.costUsd
    byAgent[s.agent] = (byAgent[s.agent] ?? 0) + s.tokens
  }
  const today = ledger.days[day]
  return {
    total,
    costUsd,
    today: today?.tokens ?? 0,
    todayCostUsd: today?.costUsd ?? 0,
    byAgent: Object.entries(byAgent)
      .map(([agent, value]) => ({ agent, total: value }))
      .sort((a, b) => b.total - a.total),
  }
}

export function loadLedger(): TokenLedger {
  try {
    const raw = readScopedStorage(STORAGE_KEY)
    if (!raw) return emptyLedger()
    const parsed = JSON.parse(raw) as Partial<TokenLedger>
    return {
      sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
      days: parsed.days && typeof parsed.days === 'object' ? parsed.days : {},
      retired: {
        tokens: finite(parsed.retired?.tokens),
        costUsd: finite(parsed.retired?.costUsd),
        byAgent:
          parsed.retired?.byAgent && typeof parsed.retired.byAgent === 'object'
            ? parsed.retired.byAgent
            : {},
      },
    }
  } catch {
    return emptyLedger()
  }
}

export function saveLedger(ledger: TokenLedger): void {
  try {
    writeScopedStorage(STORAGE_KEY, JSON.stringify(ledger))
  } catch {
    // A full quota only loses history; the live totals keep working.
  }
}
