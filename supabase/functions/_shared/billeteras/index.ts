// ---------------------------------------------------------------------------
// Wallet adapter registry. A PDF is identified by its content, never by the
// sender or the subject: each adapter's detect() looks for its fingerprint.
// To add a wallet (e.g. Mercado Pago): write an adapter with detect() and
// parse(), add it to ADAPTERS and give it fixtures and tests.
// ---------------------------------------------------------------------------

import { naranjaX } from './naranjax.ts'
import { linesToText } from './text.ts'
import type { TextLine, WalletAdapter, WalletId } from './types.ts'

export const ADAPTERS: WalletAdapter[] = [naranjaX]

/** Adapter whose fingerprint is in the PDF text, or null if the PDF is not a known wallet report. */
export function detectWallet(lines: TextLine[]): WalletAdapter | null {
  const text = linesToText(lines)
  return ADAPTERS.find((a) => a.detect(text)) ?? null
}

export function adapterById(id: WalletId | string): WalletAdapter | null {
  return ADAPTERS.find((a) => a.id === id) ?? null
}

export * from './types.ts'
export { pdfToLines, linesToText, linesFromFixture, counterpartyKey } from './text.ts'
export { isOwnCounterparty, nameMatchesHolder } from './ownership.ts'
