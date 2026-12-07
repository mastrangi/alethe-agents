import { describe, expect, it } from 'vitest'

import { compareToBooks, TOKENS_PER_WORD } from './tokenBooks'

describe('compareToBooks', () => {
  it('has nothing to say about no tokens', () => {
    expect(compareToBooks(0)).toBeNull()
    expect(compareToBooks(Number.NaN)).toBeNull()
  })

  it('gives a fraction of the smallest book below it', () => {
    const result = compareToBooks(17_000 * TOKENS_PER_WORD * 0.5)
    expect(result?.book).toBe('littlePrince')
    expect(result?.times).toBeCloseTo(0.5)
  })

  it('picks the biggest book filled at least once', () => {
    const result = compareToBooks(1_084_000 * TOKENS_PER_WORD * 3)
    expect(result?.book).toBe('harryPotterSeries')
    expect(result?.times).toBeCloseTo(3)
    expect(compareToBooks(1_084_000 * TOKENS_PER_WORD)?.book).toBe('harryPotterSeries')
    expect(compareToBooks(1_084_000 * TOKENS_PER_WORD)?.times).toBeCloseTo(1)
  })
})
