import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  detectWallet,
  linesFromFixture,
  nameMatchesHolder,
  WalletParseError,
  type TextLine,
} from '../../supabase/functions/_shared/billeteras/index'
import { naranjaX } from '../../supabase/functions/_shared/billeteras/naranjax'
import { formatCents, parseMoney, periodFromHints, yearForMonth } from '../../supabase/functions/_shared/billeteras/text'
import {
  applyOperations,
  categoryFromKeywords,
  classify,
  InMemoryApplyStore,
  type PendingOperation,
} from '../../supabase/functions/_shared/billeteras/walletImport'

const FIXTURE = readFileSync(new URL('../../fixtures/billeteras/naranjax-202612.txt', import.meta.url), 'utf8')
const LINES = linesFromFixture(FIXTURE)
const HINTS = { fileName: 'Resumen 202612.pdf' }
const OWN = ['Luis Manuel Broeders', 'María Eugenia Altamirano']

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

/** Fixture with one cell of one row replaced (to break validations). */
function tampered(match: string, replace: (l: TextLine) => TextLine): TextLine[] {
  let done = false
  return LINES.map((l) => {
    if (!done && l.cells.join(' | ').includes(match)) {
      done = true
      return replace(l)
    }
    return l
  })
}

function pending(ops = classify(naranjaX.parse(LINES, HINTS), OWN)): PendingOperation[] {
  return ops.map((o, i) => ({ ...o, id: `op-${i + 1}` }))
}

describe('detection', () => {
  it('detects Naranja X by content', () => {
    expect(detectWallet(LINES)?.id).toBe('naranjax')
  })
  it('ignores other PDFs', () => {
    expect(detectWallet([{ page: 1, cells: ['Resumen de tarjeta', 'Movimientos del mes de tu cuenta'] }])).toBeNull()
  })
})

describe('text helpers', () => {
  it.each([
    ['$ 1.503.321,20', 150332120],
    ['-$ 6.947.070,35', -694707035],
    ['USD 0,00', 0],
    ['-USD 12,50', -1250],
    ['$ 547,95', 54795],
    ['Pago con QR', null],
  ])('parseMoney(%s)', (cell, cents) => {
    expect(parseMoney(cell)?.cents ?? null).toBe(cents)
  })

  it('takes the period from the file name, then the creation date', () => {
    expect(periodFromHints({ fileName: 'Resumen 202612 (2).pdf' })).toEqual({ year: 2026, month: 12 })
    expect(periodFromHints({ fileName: 'resumen.pdf', creationDate: "D:20270103140424+00'00'" })).toEqual({ year: 2027, month: 1 })
    expect(periodFromHints({})).toBeNull()
  })

  it('handles the December -> January crossover', () => {
    expect(yearForMonth(12, { year: 2027, month: 1 })).toBe(2026)
    expect(yearForMonth(1, { year: 2026, month: 12 })).toBe(2027)
    expect(yearForMonth(12, { year: 2026, month: 12 })).toBe(2026)
  })
})

describe('own holders', () => {
  it.each([
    ['BROEDERS/LUIS MANUEL', 'Luis Manuel Broeders', true],
    ['BROEDERS LUIS MANUE', 'Luis Manuel Broeders', true],
    ['LUIS MANUEL BROEDERS', 'Luis Manuel Broeders', true],
    ['Luis Manuel Broeders', 'Luis Manuel Broeders', true],
    ['Maria Eugenia Altamira', 'María Eugenia Altamirano', true],
    ['LUIS', 'Luis Manuel Broeders', false], // a single word is not enough
    ['LUIS MANUEL GONZALEZ', 'Luis Manuel Broeders', false], // unexplained word
    ['BROE LUIS', 'Luis Manuel Broeders', false], // only the last word may be truncated
    ['LUIS MA', 'Luis Manuel Broeders', false], // truncated prefix too short
    ['Marcelo Nicolas Radin', 'Luis Manuel Broeders', false],
  ])('%s vs %s -> %s', (name, holder, expected) => {
    expect(nameMatchesHolder(name, holder)).toBe(expected)
  })
})

describe('Naranja X report 2026-12 (acceptance)', () => {
  const report = naranjaX.parse(LINES, HINTS)
  const ars = report.accounts.find((a) => a.currency === 'ARS')!
  const ops = ars.operations

  it('reads the header and only the peso account, keeping only the last 4 digits', () => {
    expect(report.holderName).toBe('Luis Manuel Broeders')
    expect(report.period).toEqual({ year: 2026, month: 12 })
    // The dollar account (···8622) is out of scope and skipped.
    expect(report.accounts.map((a) => [a.currency, a.accountLast4, a.operations.length])).toEqual([['ARS', '2017', 38]])
  })

  it('matches the report totals', () => {
    expect(ars.openingCents).toBe(150332120)
    expect(ars.closingCents).toBe(94565012)
    expect(ars.totalInCents).toBe(638939927)
    expect(ars.totalOutCents).toBe(694707035)
  })

  it('has dates with year, operation numbers and directions', () => {
    expect(ops[0]).toMatchObject({ date: '2026-12-01', kind: 'yield', direction: 'in', amountCents: 54795 })
    expect(ops.every((o) => /^2026-12-\d{2}$/.test(o.date) && /^\d+$/.test(o.operationNumber))).toBe(true)
  })

  it('groups the operations as in the report', () => {
    const of = (kind: string, direction?: string) => ops.filter((o) => o.kind === kind && (!direction || o.direction === direction))
    expect(of('yield')).toHaveLength(15)
    expect(sum(of('yield').map((o) => o.amountCents))).toBe(817427)
    expect(of('qr_payment')).toHaveLength(3)
    expect(sum(of('qr_payment').map((o) => o.amountCents))).toBe(8647035)
    expect(of('transfer_in')).toHaveLength(2)
    expect(of('transfer_out')).toHaveLength(18)
    expect(of('other')).toHaveLength(0)
  })

  it('rebuilds counterparties, including the description tail and the page-break orphan', () => {
    const names = ops.map((o) => o.counterparty)
    expect(names).toContain('VALENZUELA LAUTARO EMANUEL')
    expect(names).toContain('Marcelo Nicolas Radin')
    expect(names).toContain('Maria Eugenia Altamira')
    expect(names).toContain('LEONARDO SEBASTIAN GONZALEZ')
    expect(ops.find((o) => o.counterparty?.startsWith('CARABELLI'))).toMatchObject({ kind: 'transfer_in', amountCents: 2722500 })
  })

  it('classifies own transfers, third parties and yields', () => {
    const c = classify(report, OWN)
    const own = c.filter((o) => o.decision === 'propia')
    expect(own).toHaveLength(12)
    expect(own.filter((o) => o.direction === 'out')).toHaveLength(11)
    expect(sum(own.filter((o) => o.direction === 'out').map((o) => o.amountCents))).toBe(623700000)
    const thirdOut = c.filter((o) => o.decision === 'cargada' && o.kind === 'transfer_out')
    expect(thirdOut).toHaveLength(7)
    expect(sum(thirdOut.map((o) => o.amountCents))).toBe(62360000)
    const thirdIn = c.filter((o) => o.decision === 'cargada' && o.kind === 'transfer_in')
    expect(thirdIn.map((o) => o.amountCents)).toEqual([2722500])
    expect(c.filter((o) => o.decision === 'revisar')).toHaveLength(0)
  })

  it('without María Eugenia as a holder, her transfer is a third party', () => {
    const c = classify(report, ['Luis Manuel Broeders'])
    expect(c.filter((o) => o.decision === 'propia')).toHaveLength(11)
  })

  it('loads 10 expenses, 1 income and 1 monthly yield income on an empty household', async () => {
    const store = new InMemoryApplyStore()
    let n = 0
    const ops = pending()
    const results = await applyOperations(ops, store, { householdId: 'h', walletName: 'Naranja X', accountHolders: { '2017': 'Luis' }, nowIso: '2026-12-17T12:00:00Z', newId: () => `m-${++n}` })
    store.record(ops, results)
    const gastos = store.movements.filter((m) => m.tipo === 'gasto')
    const ingresos = store.movements.filter((m) => m.tipo === 'ingreso')
    expect(gastos).toHaveLength(10)
    expect(ingresos).toHaveLength(2)
    const yieldIncome = ingresos.find((m) => m.categoria === 'Rendimientos / Inversiones')!
    expect(yieldIncome).toMatchObject({ monto: 8174.27, fecha: '2026-12-15', detalle: 'Rendimientos Naranja X - Luis', forma_pago: null })
    expect(ingresos.find((m) => m !== yieldIncome)).toMatchObject({ monto: 27225, forma_pago: 'Transferencia', detalle: 'Naranja X · CARABELLI/ ALEJANDR' })
    expect(gastos.filter((m) => m.forma_pago === 'Billetera Digital')).toHaveLength(3)
    expect(gastos.find((m) => m.monto === 15000)).toMatchObject({ detalle: 'Naranja X · Walter David Rosales', categoria: 'Sin categoría', por_categorizar: true, origen: 'billetera' })
    expect(results.filter((r) => r.decision === 'propia')).toHaveLength(12)
  })
})

describe('validations (all or nothing)', () => {
  it('ignores running balances that are off (a pending hold lowers the later rows)', () => {
    // As in a real report: from the 20th row on, "Dinero a la fecha" is 23.859,79 lower
    // than it should be, so the last balance no longer matches "Dinero final".
    const HOLD = 2385979
    let row = 0
    let inPesos = false
    const lines = LINES.map((l) => {
      if (/cuenta en pesos/i.test(l.cells.join(' '))) inPesos = true
      if (/cuenta en d/i.test(l.cells.join(' '))) inPesos = false
      if (!inPesos || !/^\d{2}\/[A-Z]{3}$/.test(l.cells[0]) || ++row < 20) return l
      const last = l.cells.length - 1
      const shifted = formatCents(parseMoney(l.cells[last])!.cents - HOLD)
      return { ...l, cells: [...l.cells.slice(0, last), `$ ${shifted}`] }
    })
    const r = naranjaX.parse(lines, HINTS)
    const ops = r.accounts[0].operations
    expect(ops).toHaveLength(38)
    expect(r.accounts[0].closingCents).toBe(94565012)
    expect(ops.filter((o) => o.kind === 'other')).toHaveLength(0)
    const original = naranjaX.parse(LINES, HINTS).accounts[0].operations
    expect(ops.map((o) => o.direction)).toEqual(original.map((o) => o.direction))
  })
  it('rejects an amount that breaks the income/expense totals (a row was misread)', () => {
    const lines = tampered('$ 17.500,00', (l) => ({ ...l, cells: l.cells.map((c) => (c === '$ 17.500,00' ? '$ 17.400,00' : c)) }))
    expect(() => naranjaX.parse(lines, HINTS)).toThrow(/expenses add up/)
  })
  it('rejects totals that do not match', () => {
    const lines = tampered('Dinero final | $ 6.389.399,27', (l) => ({ ...l, cells: l.cells.map((c) => (c === '$ 6.389.399,27' ? '$ 6.389.399,28' : c)) }))
    expect(() => naranjaX.parse(lines, HINTS)).toThrow(/income adds up/)
  })
  it('rejects a row without operation number', () => {
    const lines = tampered('Pago con QR', (l) => ({ ...l, cells: [l.cells[0], '', ...l.cells.slice(2)] }))
    expect(() => naranjaX.parse(lines, HINTS)).toThrow(/missing operation number/)
  })
  it('rejects a report without year hints', () => {
    expect(() => naranjaX.parse(LINES, {})).toThrow(/year/)
  })
  it('skips the dollar block entirely, even with operations or broken totals', () => {
    const lines = tampered('Dinero final | USD 0,00', (l) => ({ ...l, cells: ['Dinero final', 'USD 5,00', '-USD 0,00', 'USD 9,99'] }))
    const at = lines.findIndex((l) => l.cells[0] === 'Dinero final' && l.cells[1] === 'USD 5,00')
    lines.splice(at, 0, { page: 4, cells: ['03/DIC', '90000000099', 'Transferencia recibida', 'USD 5,00', 'USD 5,00'] })
    const r = naranjaX.parse(lines, HINTS)
    expect(r.accounts.map((a) => a.currency)).toEqual(['ARS'])
    expect(r.accounts[0].operations).toHaveLength(38)
  })
  it('rejects a report without a peso account', () => {
    const pesos = LINES.findIndex((l) => /cuenta en pesos/i.test(l.cells.join(' ')))
    const lines = [...LINES.slice(0, pesos), ...LINES.filter((l) => l.page === 4)]
    expect(() => naranjaX.parse(lines, HINTS)).toThrow(/no peso account/)
  })
  it('accepts SET as September', () => {
    const lines = LINES.map((l) => ({ ...l, cells: l.cells.map((c) => c.replace(/^(\d{2})\/DIC$/, '$1/SET')) }))
    const r = naranjaX.parse(lines, { fileName: 'Resumen 202609.pdf' })
    expect(r.accounts[0].operations[0].date).toBe('2026-09-01')
  })
})

describe('dedup, links and categories', () => {
  const ctx = () => {
    let n = 0
    return { householdId: 'h', walletName: 'Naranja X', nowIso: '2026-12-17T12:00:00Z', newId: () => `m-${++n}` }
  }
  const manual = (id: string, fecha: string, monto: number, categoria = 'Otros', tipo: 'gasto' | 'ingreso' = 'gasto') => ({
    id, fecha, monto, tipo, categoria, detalle: 'manual', forma_pago: null, origen: 'manual', deleted: 0 as const,
  })

  it('links to the only manual movement with the same amount within ±2 days and learns its category', async () => {
    const store = new InMemoryApplyStore()
    store.movements.push(manual('walter', '2026-12-16', 15000, 'Hogar / Ferretería'))
    const ops = pending()
    const results = await applyOperations(ops, store, ctx())
    const op = ops.find((o) => o.amountCents === 1500000)!
    expect(results.find((r) => r.id === op.id)).toMatchObject({ decision: 'vinculada', movementId: 'walter' })
    expect(store.rules.get('walter david rosales')).toBe('Hogar / Ferretería')
    expect(store.movements.filter((m) => m.monto === 15000)).toHaveLength(1)
  })

  it('does not link outside the window, nor to another type', async () => {
    const store = new InMemoryApplyStore()
    store.movements.push(manual('far', '2026-12-17', 15000), manual('income', '2026-12-14', 15000, 'Otros', 'ingreso'))
    const results = await applyOperations(pending(), store, ctx())
    expect(results.some((r) => r.decision === 'vinculada')).toBe(false)
  })

  it('with several candidates inserts and flags posible_duplicado, inheriting a shared category', async () => {
    const store = new InMemoryApplyStore()
    store.movements.push(manual('a', '2026-12-13', 15000, 'Regalos'), manual('b', '2026-12-15', 15000, 'Regalos'))
    await applyOperations(pending(), store, ctx())
    const inserted = store.movements.find((m) => m.origen === 'billetera' && m.monto === 15000)!
    expect(inserted).toMatchObject({ posible_duplicado: true, categoria: 'Regalos', por_categorizar: false })
  })

  it('uses a counterparty rule before anything else', async () => {
    const store = new InMemoryApplyStore()
    store.rules.set('ines mabel arias', 'Préstamos Inés')
    await applyOperations(pending(), store, ctx())
    expect(store.movements.find((m) => m.monto === 50000)).toMatchObject({ categoria: 'Préstamos Inés', por_categorizar: false })
  })

  it('a later report of the same month updates the monthly yield', async () => {
    const store = new InMemoryApplyStore()
    const all = pending()
    const firstHalf = all.filter((o) => o.kind !== 'yield' || o.date <= '2026-12-07')
    const rest = all.filter((o) => o.kind === 'yield' && o.date > '2026-12-07')
    const c = ctx()
    store.record(firstHalf, await applyOperations(firstHalf, store, c))
    const yieldMov = () => store.movements.find((m) => m.categoria === 'Rendimientos / Inversiones')!
    expect(yieldMov().monto).toBeCloseTo(547.95 * 7, 2)
    store.record(rest, await applyOperations(rest, store, c))
    expect(store.movements.filter((m) => m.categoria === 'Rendimientos / Inversiones')).toHaveLength(1)
    expect(yieldMov()).toMatchObject({ monto: 8174.27, fecha: '2026-12-15', detalle: 'Rendimientos Naranja X ···2017' })
  })

  it('names the yield after the account holder, and renames it on the next report', async () => {
    const store = new InMemoryApplyStore()
    const all = pending()
    const firstHalf = all.filter((o) => o.kind === 'yield' && o.date <= '2026-12-07')
    const rest = all.filter((o) => o.kind === 'yield' && o.date > '2026-12-07')
    const c = ctx()
    store.record(firstHalf, await applyOperations(firstHalf, store, c))
    const yieldMov = () => store.movements.find((m) => m.categoria === 'Rendimientos / Inversiones')!
    expect(yieldMov().detalle).toBe('Rendimientos Naranja X ···2017')
    store.record(rest, await applyOperations(rest, store, { ...c, accountHolders: { '2017': 'Eugenia' } }))
    expect(yieldMov().detalle).toBe('Rendimientos Naranja X - Eugenia')
  })

  it('never brings back a deleted monthly yield, nor touches an edited one', async () => {
    for (const [change, decision] of [[{ deleted: 1 as const }, 'ignorada'], [{ editado_manual: true }, 'revisar']] as const) {
      const store = new InMemoryApplyStore()
      const all = pending().filter((o) => o.kind === 'yield')
      const c = ctx()
      store.record(all.slice(0, 3), await applyOperations(all.slice(0, 3), store, c))
      Object.assign(store.movements[0], change)
      const results = await applyOperations(all.slice(3), store, c)
      expect(new Set(results.map((r) => r.decision))).toEqual(new Set([decision]))
      expect(store.movements).toHaveLength(1)
      expect(store.movements[0].monto).toBeCloseTo(547.95 * 3, 2)
    }
  })

  it('guesses categories only from whole keywords', () => {
    expect(categoryFromKeywords('ESTACION SHELL')).toBe('Auto / Nafta / Cochera')
    expect(categoryFromKeywords('Marcelo Nicolas Radin')).toBeNull()
    expect(categoryFromKeywords('DIAZ CLAUDIO')).toBeNull() // "dia" must not match inside "diaz"
  })
})
