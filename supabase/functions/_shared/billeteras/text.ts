// ---------------------------------------------------------------------------
// Text helpers for wallet reports: PDF -> visual lines, Argentine amounts,
// Spanish month abbreviations, report period and name normalization.
// Pure code: no Deno or browser APIs, so the app, the Edge Function and the
// tests share it.
// ---------------------------------------------------------------------------

import type { ParseHints, TextLine } from './types.ts'

// ---------- PDF -> lines ----------

/** Minimal slice of the pdf.js API (works with unpdf and pdfjs-dist). */
export interface PdfLikeDocument {
  numPages: number
  getPage(n: number): Promise<{ getTextContent(): Promise<{ items: unknown[] }> }>
}

interface PositionedText {
  x: number
  y: number
  s: string
}

/** Max vertical distance (PDF units) between items of the same visual line. */
const SAME_LINE_TOLERANCE = 2

/** Groups the text items of every page into visual lines (top to bottom, cells left to right). */
export async function pdfToLines(pdf: PdfLikeDocument): Promise<TextLine[]> {
  const lines: TextLine[] = []
  for (let page = 1; page <= pdf.numPages; page++) {
    const content = await (await pdf.getPage(page)).getTextContent()
    const items: PositionedText[] = []
    for (const raw of content.items) {
      const it = raw as { str?: unknown; transform?: unknown }
      if (typeof it.str !== 'string' || !it.str.trim() || !Array.isArray(it.transform)) continue
      items.push({ x: Number(it.transform[4]), y: Number(it.transform[5]), s: it.str.trim() })
    }
    items.sort((a, b) => b.y - a.y || a.x - b.x)
    let current: PositionedText[] = []
    const flush = () => {
      if (current.length) lines.push({ page, cells: current.sort((a, b) => a.x - b.x).map((i) => i.s) })
      current = []
    }
    for (const it of items) {
      if (current.length && Math.abs(current[0].y - it.y) > SAME_LINE_TOLERANCE) flush()
      current.push(it)
    }
    flush()
  }
  return lines
}

/** Plain text of the lines, used by the adapters' detect(). */
export function linesToText(lines: TextLine[]): string {
  return lines.map((l) => l.cells.join(' ')).join('\n')
}

/** Reads the fixture format used by the tests: one line per row, "p<page> cell | cell | ...". */
export function linesFromFixture(text: string): TextLine[] {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      const m = /^p(\d+) (.*)$/.exec(l)
      if (!m) throw new Error(`Bad fixture line: ${l}`)
      return { page: Number(m[1]), cells: m[2].split(' | ').map((c) => c.trim()) }
    })
}

// ---------- Amounts ----------

/** Matches a money cell: "$ 1.503.321,20", "-$ 6.947.070,35", "USD 0,00", "-USD 0,00", "U$S 10,50". */
const RE_MONEY = /^(-)?\s*(\$|USD|U\$S|US\$)\s*(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})$/

export interface Money {
  currency: 'ARS' | 'USD'
  /** Signed amount in cents. */
  cents: number
}

/** Parses an Argentine money cell into signed cents, or null if the cell is not money. */
export function parseMoney(cell: string): Money | null {
  const m = RE_MONEY.exec(cell.replace(/\u00a0/g, ' ').trim())
  if (!m) return null
  const cents = Number(m[3].replace(/\./g, '')) * 100 + Number(m[4])
  return { currency: m[2] === '$' ? 'ARS' : 'USD', cents: m[1] ? -cents : cents }
}

/** Cents -> "1.234,56" (Argentine format, for messages). */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  const int = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${sign}${int},${String(abs % 100).padStart(2, '0')}`
}

// ---------- Dates ----------

const MONTHS: Record<string, number> = {
  ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6, JUL: 7, AGO: 8, SEP: 9, SET: 9, OCT: 10, NOV: 11, DIC: 12,
}

/** "DIC" -> 12; accepts both SEP and SET. Null if unknown. */
export function monthFromAbbreviation(abbr: string): number | null {
  return MONTHS[abbr.trim().toUpperCase().slice(0, 3)] ?? null
}

/** Year and month from a creation date in ISO form or in the raw PDF form "D:YYYYMMDD...". */
function periodFromDateString(s: string | null | undefined): { year: number; month: number } | null {
  if (!s) return null
  const m = /^(?:D:)?(\d{4})-?(\d{2})/.exec(s.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  return month >= 1 && month <= 12 ? { year, month } : null
}

/**
 * Month the report belongs to, from the soft hints: the YYYYMM in the file name,
 * then the PDF creation date, then the mail date. Null if none is usable.
 */
export function periodFromHints(hints: ParseHints): { year: number; month: number } | null {
  const fromName = /(?:^|\D)(20\d{2})(0[1-9]|1[0-2])(?:\D|$)/.exec(hints.fileName ?? '')
  if (fromName) return { year: Number(fromName[1]), month: Number(fromName[2]) }
  return periodFromDateString(hints.creationDate) ?? periodFromDateString(hints.mailDate)
}

/**
 * Year for a row that only prints day and month: the one closest to the report
 * period, so a "DIC" row in a January report falls in the previous year.
 */
export function yearForMonth(month: number, period: { year: number; month: number }): number {
  const diff = month - period.month
  if (diff > 6) return period.year - 1
  if (diff < -6) return period.year + 1
  return period.year
}

export function isoDate(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day))
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null
  return d.toISOString().slice(0, 10)
}

// ---------- Names ----------

/** Lowercase words without accents or symbols: "BROEDERS/LUIS MANUEL" -> ["broeders", "luis", "manuel"]. */
export function nameWords(name: string | null | undefined): string[] {
  return (name ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

/** Normalized key used to store and match counterparty rules. */
export function counterpartyKey(name: string | null | undefined): string {
  return nameWords(name).join(' ')
}
