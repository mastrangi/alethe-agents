import { describe, expect, it } from 'vitest'

import { BOOKS, compareToBooks, TOKENS_PER_WORD } from './tokenBooks'

const tokensOf = (words: number) => words * TOKENS_PER_WORD

describe('compareToBooks', () => {
  it('has nothing to say about no tokens', () => {
    expect(compareToBooks(0)).toEqual([])
    expect(compareToBooks(Number.NaN)).toEqual([])
  })

  it('gives a fraction of the smallest book below it', () => {
    const [only] = compareToBooks(tokensOf(17_000) * 0.5)
    expect(only.book).toBe('littlePrince')
    expect(only.times).toBeCloseTo(0.5)
  })

  it('lists every book filled 1 to 1000 times, closest to 1× first', () => {
    const result = compareToBooks(tokensOf(1_084_000) * 50)
    expect(result.length).toBeGreaterThan(5)
    expect(result.every((c) => c.times >= 1 && c.times < 1000)).toBe(true)
    expect(result.map((c) => c.times)).toEqual(
      [...result.map((c) => c.times)].sort((a, b) => a - b),
    )
    expect(result.find((c) => c.book === 'harryPotterSeries')?.times).toBeCloseTo(50)
    expect(result.some((c) => c.book === 'wikipedia')).toBe(false)
  })

  it('keeps the books smallest first', () => {
    const words = BOOKS.map((b) => b.words)
    expect(words).toEqual([...words].sort((a, b) => a - b))
  })
})
