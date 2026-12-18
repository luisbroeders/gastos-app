// ---------------------------------------------------------------------------
// Naranja X adapter: "Movimientos del mes de tu cuenta" PDF report.
//
// Layout (one block per account, pesos first, then dollars; only the peso
// account is read, the dollar block is skipped):
//   Datos cuenta en pesos
//   Número de cuenta | Moneda
//   <account number> | Pesos
//   Movimientos del mes de tu cuenta
//   Dinero inicial | $ 1.503.321,20
//   01/DIC | <op number> | Transferencia recibida | $ 6.354.000,00 | $ 7.857.869,15
//   BROEDERS/LUIS MANUEL            <- counterparty, on one or more continuation lines
//   ...
//   Dinero final | $ 6.389.399,27 | -$ 6.947.070,35 | $ 945.650,12
//
// The amount sits in the "Ingreso" or "Egreso" column, but the text does not
// say which one: the direction comes from the description (a known kind), or
// else from the sign of the balance change. The running balance itself is NOT
// validated: Naranja X sometimes prints it off (e.g. a pending hold lowers the
// "Dinero a la fecha" of later rows), while the rows and the income/expense
// totals are still right. The totals are the check that every row was read. Rows have no
// year: it comes from the hints (file name YYYYMM, PDF creation date).
// A page break can push the tail of a counterparty name to the next page
// (e.g. "EMANUEL" alone at the top): it still belongs to the previous row.
// ---------------------------------------------------------------------------

import {
  formatCents,
  isoDate,
  monthFromAbbreviation,
  parseMoney,
  periodFromHints,
  yearForMonth,
} from './text.ts'
import {
  WalletParseError,
  type Direction,
  type OperationKind,
  type ParseHints,
  type TextLine,
  type WalletAccount,
  type WalletAdapter,
  type WalletCurrency,
  type WalletOperation,
  type WalletReport,
} from './types.ts'

function normalize(t: string): string {
  return t
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** Known row descriptions; whatever follows them on the same cell starts the counterparty. */
const KINDS: Array<{ prefix: string; kind: OperationKind; direction: Direction | null }> = [
  { prefix: 'rendimiento diario', kind: 'yield', direction: 'in' },
  { prefix: 'rendimiento', kind: 'yield', direction: 'in' },
  { prefix: 'transferencia enviada', kind: 'transfer_out', direction: 'out' },
  { prefix: 'transferencia recibida', kind: 'transfer_in', direction: 'in' },
  { prefix: 'pago con qr', kind: 'qr_payment', direction: 'out' },
]

/** Table header lines that may repeat on every page; they are not continuation lines. */
const HEADER_LINES = [
  'movimientos del mes de tu cuenta',
  'n de dinero a la',
  'no de dinero a la',
  'fecha descripcion ingreso egreso',
  'operacion fecha',
].map((h) => h.replace(/[^a-z ]/g, ''))

function isHeaderLine(text: string): boolean {
  const t = normalize(text).replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim()
  return HEADER_LINES.includes(t)
}

const RE_ROW_DATE = /^(\d{2})\/([A-Za-z]{3})$/
const RE_SECTION = /^datos cuenta en (pesos|dolares)/
const RE_TAX_ID = /^\d{2}-?\d{8}-?\d$/

function splitDescription(raw: string): { description: string; kind: OperationKind; direction: Direction | null; tail: string } {
  const n = normalize(raw)
  for (const k of KINDS) {
    if (n === k.prefix || n.startsWith(k.prefix + ' ')) {
      const words = raw.trim().split(/\s+/)
      const prefixWords = k.prefix.split(' ').length
      return {
        description: words.slice(0, prefixWords).join(' '),
        kind: k.kind,
        direction: k.direction,
        tail: words.slice(prefixWords).join(' '),
      }
    }
  }
  return { description: raw.trim(), kind: 'other', direction: null, tail: '' }
}

interface DraftOperation extends Omit<WalletOperation, 'counterparty' | 'direction'> {
  direction: Direction | null
  expectedDirection: Direction | null
  counterpartyParts: string[]
}

interface DraftAccount {
  currency: WalletCurrency
  accountLast4: string | null
  openingCents: number | null
  closing: { inCents: number; outCents: number; closingCents: number } | null
  operations: DraftOperation[]
}

function holderFromHeader(lines: TextLine[]): string | null {
  // The holder name is the first line of page 1, right above the tax id (CUIL).
  const first = lines.findIndex((l) => l.page === 1)
  if (first < 0) return null
  for (let i = first; i < Math.min(lines.length - 1, first + 6); i++) {
    const text = lines[i].cells.join(' ').trim()
    const next = lines[i + 1].cells.join(' ').trim()
    if (/^[\p{L} .'-]+$/u.test(text) && RE_TAX_ID.test(next)) return text.replace(/\s+/g, ' ')
  }
  return null
}

function parseNaranjaX(lines: TextLine[], hints: ParseHints): WalletReport {
  const issues: string[] = []
  const period = periodFromHints(hints)
  if (!period) issues.push('cannot tell the report year: no YYYYMM in the file name and no creation date')

  const accounts: DraftAccount[] = []
  let account: DraftAccount | null = null
  let expectAccountNumber = false
  let inTable = false

  for (const line of lines) {
    const text = line.cells.join(' ').trim()
    const n = normalize(text)
    const where = `page ${line.page}`

    const section = RE_SECTION.exec(n)
    if (section) {
      if (account && inTable) issues.push(`${where}: account block without "Dinero final"`)
      expectAccountNumber = false
      inTable = false
      // Dollar accounts are out of scope: their block is skipped (not parsed, not validated)
      // until the next section header.
      if (section[1] === 'dolares') {
        account = null
        continue
      }
      account = { currency: 'ARS', accountLast4: null, openingCents: null, closing: null, operations: [] }
      accounts.push(account)
      continue
    }
    if (!account) continue

    if (n.startsWith('numero de cuenta')) {
      expectAccountNumber = true
      continue
    }
    if (expectAccountNumber) {
      expectAccountNumber = false
      const digits = (line.cells[0] ?? '').replace(/\D/g, '')
      if (digits.length >= 4) account.accountLast4 = digits.slice(-4)
      else issues.push(`${where}: unreadable account number`)
      continue
    }

    if (n.startsWith('dinero inicial')) {
      const money = line.cells.map(parseMoney).filter((m) => m !== null)
      if (money.length !== 1) issues.push(`${where}: unreadable "Dinero inicial"`)
      else {
        if (money[0].currency !== account.currency) issues.push(`${where}: "Dinero inicial" in the wrong currency`)
        account.openingCents = money[0].cents
      }
      inTable = true
      continue
    }

    if (n.startsWith('dinero final')) {
      const money = line.cells.map(parseMoney).filter((m) => m !== null)
      if (money.length !== 3) issues.push(`${where}: unreadable "Dinero final"`)
      else {
        if (money.some((m) => m.currency !== account!.currency)) issues.push(`${where}: "Dinero final" in the wrong currency`)
        account.closing = { inCents: Math.abs(money[0].cents), outCents: Math.abs(money[1].cents), closingCents: money[2].cents }
      }
      inTable = false
      continue
    }

    if (!inTable) continue

    const date = RE_ROW_DATE.exec(line.cells[0] ?? '')
    if (date) {
      const opNumber = (line.cells[1] ?? '').trim()
      const moneyAt = line.cells.findIndex((c, i) => i >= 2 && parseMoney(c) !== null)
      const money = moneyAt < 0 ? [] : line.cells.slice(moneyAt).map(parseMoney)
      const day = Number(date[1])
      const month = monthFromAbbreviation(date[2])
      const label = `${where}, row ${date[0]} ${opNumber || '(no number)'}`
      let iso: string | null = null
      if (month === null) issues.push(`${label}: unknown month "${date[2]}"`)
      else if (period) iso = isoDate(yearForMonth(month, period), month, day)
      if (period && month !== null && !iso) issues.push(`${label}: invalid date`)
      if (!/^\d+$/.test(opNumber)) issues.push(`${label}: missing operation number`)
      if (money.length !== 2 || money.some((m) => m === null)) {
        issues.push(`${label}: expected an amount and a balance`)
        continue
      }
      const [amount, balance] = money as NonNullable<(typeof money)[number]>[]
      if (amount.cents <= 0) issues.push(`${label}: amount must be positive`)
      if (amount.currency !== account.currency || balance.currency !== account.currency) issues.push(`${label}: wrong currency`)
      const split = splitDescription(line.cells.slice(2, moneyAt).join(' '))
      account.operations.push({
        date: iso ?? '',
        operationNumber: opNumber,
        description: split.description,
        kind: split.kind,
        direction: null,
        expectedDirection: split.direction,
        amountCents: amount.cents,
        balanceCents: balance.cents,
        counterpartyParts: split.tail ? [split.tail] : [],
      })
      continue
    }

    if (isHeaderLine(text)) continue
    // Continuation line: more of the previous row's counterparty (also across a page break).
    const last = account.operations[account.operations.length - 1]
    if (!last) issues.push(`${where}: text before the first row: "${text.slice(0, 40)}"`)
    else if (line.cells.some((c) => parseMoney(c) !== null)) issues.push(`${where}: unexpected amount after row ${last.operationNumber}`)
    else last.counterpartyParts.push(text)
  }

  if (account && inTable) issues.push('last account block without "Dinero final"')
  if (accounts.length === 0) issues.push('no peso account block found')

  const result: WalletAccount[] = []
  const seenNumbers = new Set<string>()
  for (const acc of accounts) {
    const label = `account ${acc.currency}`
    if (acc.accountLast4 === null) issues.push(`${label}: missing account number`)
    if (acc.openingCents === null || acc.closing === null) {
      issues.push(`${label}: missing "Dinero inicial" or "Dinero final"`)
      continue
    }
    // Direction: the known kind decides; the balance change is only a hint (it is not
    // validated, see the header). Only an exact opposite change overrides the kind.
    let balance = acc.openingCents
    let totalIn = 0
    let totalOut = 0
    for (const op of acc.operations) {
      const delta = op.balanceCents - balance
      const exact: Direction | null = delta === op.amountCents ? 'in' : delta === -op.amountCents ? 'out' : null
      if (op.expectedDirection && exact && exact !== op.expectedDirection) {
        // A known description that clearly moved the other way is not trusted: it goes to review.
        op.direction = exact
        op.kind = 'other'
      } else {
        op.direction = op.expectedDirection ?? exact ?? (delta > 0 ? 'in' : 'out')
      }
      if (op.direction === 'in') totalIn += op.amountCents
      else totalOut += op.amountCents
      if (seenNumbers.has(op.operationNumber)) issues.push(`${label}: repeated operation number ${op.operationNumber}`)
      seenNumbers.add(op.operationNumber)
      balance = op.balanceCents
    }
    const { inCents, outCents, closingCents } = acc.closing
    if (totalIn !== inCents) issues.push(`${label}: income adds up to ${formatCents(totalIn)}, report says ${formatCents(inCents)}`)
    if (totalOut !== outCents) issues.push(`${label}: expenses add up to ${formatCents(totalOut)}, report says ${formatCents(outCents)}`)

    result.push({
      currency: acc.currency,
      accountLast4: acc.accountLast4 ?? '',
      openingCents: acc.openingCents,
      closingCents,
      totalInCents: inCents,
      totalOutCents: outCents,
      operations: acc.operations.map((op) => ({
        date: op.date,
        operationNumber: op.operationNumber,
        description: op.description,
        counterparty: op.counterpartyParts.join(' ').replace(/\s+/g, ' ').trim() || null,
        kind: op.kind,
        direction: op.direction ?? 'out',
        amountCents: op.amountCents,
        balanceCents: op.balanceCents,
      })),
    })
  }

  if (issues.length) throw new WalletParseError(issues)
  return { wallet: 'naranjax', holderName: holderFromHeader(lines), period: period!, accounts: result }
}

export const naranjaX: WalletAdapter = {
  id: 'naranjax',
  displayName: 'Naranja X',
  detect(text: string): boolean {
    const n = normalize(text)
    return n.includes('naranja digital compania financiera') && n.includes('movimientos del mes de tu cuenta')
  },
  parse: parseNaranjaX,
}
