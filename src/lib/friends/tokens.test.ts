import { describe, expect, it } from 'vitest'

import { localDay, summarizeHistory } from './tokens'

describe('summarizeHistory', () => {
  it('splits today and the last 7 days out of the whole history', () => {
    const now = new Date(2026, 11, 7, 15)
    const summary = summarizeHistory(
      {
        total: 1000,
        costUsd: 10,
        byAgent: [{ agent: 'Claude Code', total: 1000 }],
        days: [
          { date: '2026-11-30', tokens: 500, costUsd: 5 }, // 8 days ago: outside the week
          { date: '2026-12-01', tokens: 200, costUsd: 2 }, // 6 days ago: inside
          { date: '2026-12-07', tokens: 300, costUsd: 3 },
        ],
      },
      now,
    )
    expect(summary.today).toBe(300)
    expect(summary.week).toBe(500)
    expect(summary.weekCostUsd).toBe(5)
    expect(summary.total).toBe(1000)
  })

  it('formats local days with padding', () => {
    expect(localDay(new Date(2026, 0, 5))).toBe('2026-01-05')
  })
})
