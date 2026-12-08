/**
 * Puts a token count in human terms: how many times well-known books, series and texts it would
 * fill. Word counts are the usual published estimates (English editions); a word is about 1.3
 * tokens, so this is an order of magnitude, not an exact figure.
 */

export const TOKENS_PER_WORD = 1.3

export const BOOKS = [
  { id: 'littlePrince', words: 17_000 },
  { id: 'aliceWonderland', words: 26_400 },
  { id: 'greatGatsby', words: 47_100 },
  { id: 'philosophersStone', words: 77_000 },
  { id: 'nineteenEightyFour', words: 89_000 },
  { id: 'hobbit', words: 95_400 },
  { id: 'mobyDick', words: 206_000 },
  { id: 'gameOfThronesBook', words: 298_000 },
  { id: 'donQuixote', words: 430_000 },
  { id: 'lordOfTheRings', words: 481_000 },
  { id: 'lesMiserables', words: 545_000 },
  { id: 'warAndPeace', words: 587_000 },
  { id: 'bible', words: 783_000 },
  { id: 'shakespeare', words: 884_000 },
  { id: 'harryPotterSeries', words: 1_084_000 },
  { id: 'searchOfLostTime', words: 1_267_000 },
  { id: 'songOfIceAndFire', words: 1_770_000 },
  { id: 'wikipedia', words: 4_900_000_000 },
] as const

export type BookId = (typeof BOOKS)[number]['id']

export type BookComparison = { book: BookId; times: number }

/** Only comparisons between 1× and this read as a picture; past it the number means little. */
const MAX_TIMES = 1000

/**
 * Every book the tokens fill between 1 and 1000 times, closest to 1× first. Below the smallest
 * book it returns the fraction of it (times < 1). Nothing for no tokens.
 */
export function compareToBooks(tokens: number): BookComparison[] {
  if (!Number.isFinite(tokens) || tokens <= 0) return []
  const all = BOOKS.map((book) => ({
    book: book.id,
    times: tokens / (book.words * TOKENS_PER_WORD),
  }))
  const fitting = all.filter((c) => c.times >= 1 && c.times < MAX_TIMES)
  if (fitting.length > 0) return fitting.sort((a, b) => a.times - b.times)
  const smallest = all[0]
  return smallest.times < 1 ? [smallest] : [all[all.length - 1]]
}
