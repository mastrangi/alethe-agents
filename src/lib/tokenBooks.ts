/**
 * Puts a token count in human terms: how many times a well-known book it would fill. Word counts
 * are the usual published estimates; a word is about 1.3 tokens, so this is an order of magnitude,
 * not an exact figure.
 */

export const TOKENS_PER_WORD = 1.3

export type BookId =
  'littlePrince' | 'philosophersStone' | 'lordOfTheRings' | 'harryPotterSeries' | 'wikipedia'

/** Smallest first. */
export const BOOKS: ReadonlyArray<{ id: BookId; words: number }> = [
  { id: 'littlePrince', words: 17_000 },
  { id: 'philosophersStone', words: 77_000 },
  { id: 'lordOfTheRings', words: 481_000 },
  { id: 'harryPotterSeries', words: 1_084_000 },
  { id: 'wikipedia', words: 4_900_000_000 },
]

export type BookComparison = { book: BookId; times: number }

/**
 * The biggest book the tokens fill at least once, and how many times. Below the smallest book it
 * returns the fraction of it (times < 1). Nothing for no tokens.
 */
export function compareToBooks(tokens: number): BookComparison | null {
  if (!Number.isFinite(tokens) || tokens <= 0) return null
  let pick = BOOKS[0]
  for (const book of BOOKS) {
    if (tokens >= book.words * TOKENS_PER_WORD) pick = book
  }
  return { book: pick.id, times: tokens / (pick.words * TOKENS_PER_WORD) }
}
