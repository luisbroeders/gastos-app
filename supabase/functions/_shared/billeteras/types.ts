// ---------------------------------------------------------------------------
// Types shared by every digital-wallet adapter (Naranja X today, Mercado Pago
// later). Adapters are pure: they get the PDF text already split into visual
// lines and return a validated report, or throw WalletParseError.
// ---------------------------------------------------------------------------

export type WalletId = 'naranjax' | 'mercadopago'
export type WalletCurrency = 'ARS' | 'USD'

/** One visual line of the PDF: the text items that share the same baseline, left to right. */
export interface TextLine {
  page: number
  cells: string[]
}

export type OperationKind = 'yield' | 'qr_payment' | 'transfer_out' | 'transfer_in' | 'other'
export type Direction = 'in' | 'out'

export interface WalletOperation {
  date: string // YYYY-MM-DD
  operationNumber: string
  /** Row description as printed, without the counterparty name (e.g. "Transferencia enviada"). */
  description: string
  /** Counterparty name rebuilt from the description tail and the continuation lines, if any. */
  counterparty: string | null
  kind: OperationKind
  direction: Direction
  /** Always positive, in cents. */
  amountCents: number
  /** Account balance after the operation, in cents. */
  balanceCents: number
}

export interface WalletAccount {
  currency: WalletCurrency
  /** Only the last 4 digits: the full account number is never kept. */
  accountLast4: string
  openingCents: number
  closingCents: number
  totalInCents: number
  totalOutCents: number
  operations: WalletOperation[]
}

export interface WalletReport {
  wallet: WalletId
  /** Account holder name printed in the header (counts as an own holder). */
  holderName: string | null
  /** Month the report belongs to. */
  period: { year: number; month: number }
  accounts: WalletAccount[]
}

/** Soft hints that come with the PDF; the content always wins. */
export interface ParseHints {
  /** Attachment file name, e.g. "Resumen 202612.pdf" (YYYYMM gives the year). */
  fileName?: string | null
  /** PDF creation date: ISO string or the raw PDF form "D:20261217140424+00'00'". */
  creationDate?: string | null
  /** Mail date, used as a last resort for the year. */
  mailDate?: string | null
}

export interface WalletAdapter {
  id: WalletId
  /** Name shown in the UI and used as the movement detail prefix ("Naranja X · ..."). */
  displayName: string
  /** True if the plain text of the PDF belongs to this wallet. */
  detect(text: string): boolean
  /** Parses and validates the whole report. All or nothing: throws WalletParseError on any issue. */
  parse(lines: TextLine[], hints: ParseHints): WalletReport
}

export class WalletParseError extends Error {
  issues: string[]
  constructor(issues: string[]) {
    super(`Invalid wallet report: ${issues.slice(0, 5).join('; ')}${issues.length > 5 ? ` (+${issues.length - 5} more)` : ''}`)
    this.issues = issues
    this.name = 'WalletParseError'
  }
}
