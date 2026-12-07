import type { TokenHistory } from '../tauri'

/** What the friends panel and presence show about one person's tokens. */
export type TokenSummary = {
  total: number
  costUsd: number
  today: number
  todayCostUsd: number
  /** Last 7 local days, today included. */
  week: number
  weekCostUsd: number
  byAgent: Array<{ agent: string; total: number }>
}

/** Local calendar day as YYYY-MM-DD. */
export function localDay(at: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
}

export function summarizeHistory(history: TokenHistory, now: Date = new Date()): TokenSummary {
  const today = localDay(now)
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6)
  const fromDay = localDay(weekStart)
  let todayTokens = 0
  let todayCost = 0
  let week = 0
  let weekCost = 0
  for (const day of history.days) {
    if (day.date === today) {
      todayTokens += day.tokens
      todayCost += day.costUsd
    }
    if (day.date >= fromDay && day.date <= today) {
      week += day.tokens
      weekCost += day.costUsd
    }
  }
  return {
    total: history.total,
    costUsd: history.costUsd,
    today: todayTokens,
    todayCostUsd: todayCost,
    week,
    weekCostUsd: weekCost,
    byAgent: history.byAgent,
  }
}
