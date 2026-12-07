import { describe, expect, it } from 'vitest'

import { emptyLedger, recordObservations, summarizeLedger } from './tokenLedger'

describe('token ledger', () => {
  it('counts each session once and only adds what it spent since', () => {
    let ledger = recordObservations(
      emptyLedger(),
      [
        { agent: 'claude', sessionId: 'a', totalTokens: 1000, costUsd: 0.5 },
        { agent: 'codex', sessionId: 'b', totalTokens: 300, costUsd: null },
      ],
      '2026-12-06',
    )
    ledger = recordObservations(
      ledger,
      [{ agent: 'claude', sessionId: 'a', totalTokens: 1500, costUsd: 0.75 }],
      '2026-12-07',
    )
    // The same reading again changes nothing.
    const same = recordObservations(
      ledger,
      [{ agent: 'claude', sessionId: 'a', totalTokens: 1500, costUsd: 0.75 }],
      '2026-12-07',
    )
    expect(same).toBe(ledger)

    const summary = summarizeLedger(ledger, '2026-12-07')
    expect(summary.total).toBe(1800)
    expect(summary.costUsd).toBeCloseTo(0.75)
    expect(summary.today).toBe(500)
    expect(summary.todayCostUsd).toBeCloseTo(0.25)
    expect(summary.byAgent).toEqual([
      { agent: 'claude', total: 1500 },
      { agent: 'codex', total: 300 },
    ])
  })

  it('never goes down when a reading is lower', () => {
    let ledger = recordObservations(
      emptyLedger(),
      [{ agent: 'claude', sessionId: 'a', totalTokens: 1000, costUsd: 1 }],
      '2026-12-07',
    )
    ledger = recordObservations(
      ledger,
      [{ agent: 'claude', sessionId: 'a', totalTokens: 10, costUsd: 0 }],
      '2026-12-07',
    )
    expect(summarizeLedger(ledger, '2026-12-07').total).toBe(1000)
  })

  it('ignores invalid numbers and empty session ids', () => {
    const ledger = recordObservations(
      emptyLedger(),
      [
        { agent: 'claude', sessionId: '', totalTokens: 50, costUsd: 1 },
        { agent: 'claude', sessionId: 'x', totalTokens: Number.NaN, costUsd: -3 },
      ],
      '2026-12-07',
    )
    expect(summarizeLedger(ledger, '2026-12-07').total).toBe(0)
  })
})
