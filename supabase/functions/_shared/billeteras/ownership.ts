// ---------------------------------------------------------------------------
// Own-account transfers: is a counterparty name one of the household's own
// holders? Reports truncate and reorder names ("BROEDERS LUIS MANUE",
// "BROEDERS/LUIS MANUEL", "Maria Eugenia Altamira"), so the match is by words:
//   - the counterparty has at least 2 words;
//   - every counterparty word equals a distinct word of the holder name, except
//     the last one, which may be a truncated prefix (3+ letters);
//   - nothing is left unexplained (extra words mean another person).
// ---------------------------------------------------------------------------

import { nameWords } from './text.ts'

const MIN_WORDS = 2
const MIN_PREFIX = 3

/** True if `counterparty` is a (possibly truncated or reordered) form of `holder`. */
export function nameMatchesHolder(counterparty: string | null | undefined, holder: string | null | undefined): boolean {
  const words = nameWords(counterparty)
  const available = nameWords(holder)
  if (words.length < MIN_WORDS || available.length < MIN_WORDS) return false
  // Exact words first, so a truncated last word cannot steal a word another one needs.
  const pending: string[] = []
  for (const w of words) {
    const i = available.indexOf(w)
    if (i >= 0) available.splice(i, 1)
    else pending.push(w)
  }
  if (pending.length === 0) return true
  if (pending.length > 1) return false
  const lastWord = words[words.length - 1]
  const truncated = pending[0]
  if (truncated !== lastWord || truncated.length < MIN_PREFIX) return false
  return available.some((h) => h.length > truncated.length && h.startsWith(truncated))
}

/** True if the counterparty matches any of the own holders. */
export function isOwnCounterparty(counterparty: string | null | undefined, holders: Array<string | null | undefined>): boolean {
  return holders.some((h) => nameMatchesHolder(counterparty, h))
}
