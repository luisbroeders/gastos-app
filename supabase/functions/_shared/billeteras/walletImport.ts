// ---------------------------------------------------------------------------
// From a parsed wallet report to household movements, in two phases:
//
// 1. classify(): pure proposal per operation, no database. Used for the
//    preview of an import in test mode.
//      own-account transfer -> 'propia'   (not loaded; "Cargar igual" in the UI)
//      unknown kind, transfer without counterparty -> 'revisar'
//    (adapters only return peso accounts: dollar accounts are out of scope)
//      everything else -> 'cargada'
//
// 2. applyOperations(): turns the 'cargada' proposals into movements, against
//    the current state of the database (through ApplyStore):
//      - yields: one income per account and month, named after the account
//        holder ("Rendimientos Naranja X - Luis"), updated by later reports
//        (never touched if the user edited or deleted it);
//      - payments and transfers: linked to a manual movement with the same
//        type, exact amount and date within ±LINK_WINDOW_DAYS when there is
//        exactly one; with several candidates, inserted and flagged
//        posible_duplicado; with none, inserted;
//      - category cascade: counterparty rule -> linked/candidate manual
//        movement -> keywords -> yield category -> "Sin categoría" (flagged
//        por_categorizar).
//
// Already processed operations (same wallet, account and operation number)
// are filtered out by the caller before this point, so a movement the user
// soft-deleted is never brought back.
// ---------------------------------------------------------------------------

import { CATEGORY_KEYWORDS } from '../categoryKeywords.ts'
import { isOwnCounterparty } from './ownership.ts'
import { counterpartyKey, nameWords } from './text.ts'
import type { OperationKind, WalletCurrency, WalletId, WalletOperation, WalletReport } from './types.ts'

export type Decision = 'cargada' | 'vinculada' | 'propia' | 'ignorada' | 'revisar'
export type MovementType = 'gasto' | 'ingreso'

export const LINK_WINDOW_DAYS = 2
export const YIELD_CATEGORY = 'Rendimientos / Inversiones'
export const UNCATEGORIZED = 'Sin categoría'
export const WALLET_ORIGIN = 'billetera' as const

/** One operation of a report, flattened with its account, plus the decision. */
export interface ClassifiedOperation extends WalletOperation {
  wallet: WalletId
  accountLast4: string
  currency: WalletCurrency
  decision: Decision
  /** Why it was not loaded (shown in the UI), or null. */
  reason: string | null
}

export function classify(report: WalletReport, ownHolders: string[]): ClassifiedOperation[] {
  const holders = [...ownHolders, report.holderName]
  const out: ClassifiedOperation[] = []
  for (const acc of report.accounts) {
    for (const op of acc.operations) {
      let decision: Decision = 'cargada'
      let reason: string | null = null
      const isTransfer = op.kind === 'transfer_in' || op.kind === 'transfer_out'
      if (op.kind === 'other') {
        decision = 'revisar'
        reason = 'Operación no reconocida'
      } else if (isTransfer && !op.counterparty) {
        decision = 'revisar'
        reason = 'Transferencia sin nombre de contraparte'
      } else if (isTransfer && isOwnCounterparty(op.counterparty, holders)) {
        decision = 'propia'
        reason = 'Transferencia entre cuentas propias'
      }
      out.push({ ...op, wallet: report.wallet, accountLast4: acc.accountLast4, currency: acc.currency, decision, reason })
    }
  }
  return out
}

// ---------- Apply ----------

export interface MovementRow {
  id: string
  fecha: string
  monto: number
  tipo: MovementType
  categoria: string
  detalle: string
  forma_pago: string | null
  origen?: string | null
  editado_manual?: boolean | null
  deleted: boolean | 0 | 1
}

export interface NewMovement {
  id: string
  household_id: string
  fecha: string
  categoria: string
  detalle: string
  monto: number
  tipo: MovementType
  forma_pago: string | null
  created_by: string | null
  created_by_nombre: string
  origen: typeof WALLET_ORIGIN
  por_categorizar: boolean
  editado_manual: boolean
  posible_duplicado: boolean
  updated_at: string
  deleted: 0
}

export type MovementChanges = Partial<Pick<NewMovement, 'fecha' | 'monto' | 'detalle' | 'updated_at'>>

/** An operation ready to apply: a stored record (id) with its 'cargada' proposal. */
export interface PendingOperation extends ClassifiedOperation {
  id: string
}

export interface AppliedOperation {
  id: string
  decision: Decision
  movementId: string | null
  reason: string | null
}

export interface ApplyStore {
  /** Manual (non-wallet), not deleted movements of that type and exact amount, dated in [from, to]. */
  manualCandidates(tipo: MovementType, monto: number, from: string, to: string): Promise<MovementRow[]>
  /** Which of these movement ids are already linked to some wallet operation. */
  linkedMovementIds(ids: string[]): Promise<Set<string>>
  /** Already applied yield operations of that account and month (YYYY-MM). */
  appliedYields(wallet: WalletId, accountLast4: string, month: string): Promise<Array<{ amountCents: number; date: string; movementId: string | null }>>
  getMovement(id: string): Promise<MovementRow | null>
  insertMovement(m: NewMovement): Promise<void>
  updateMovement(id: string, changes: MovementChanges): Promise<void>
  /** Category of the counterparty rule for this key, or null. */
  ruleCategory(key: string): Promise<string | null>
  /** Saves a learned rule (only if there is none for the key). */
  learnRule(key: string, counterparty: string, category: string): Promise<void>
}

export interface ApplyContext {
  householdId: string
  walletName: string // "Naranja X"
  /** Holder name shown for each account (by last 4 digits), e.g. { '2017': 'Luis' }. */
  accountHolders?: Record<string, string | null>
  nowIso: string
  newId: () => string
}

function shiftDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

function centsToAmount(cents: number): number {
  return Math.round(cents) / 100
}

const PAYMENT_METHOD: Partial<Record<OperationKind, string>> = {
  qr_payment: 'Billetera Digital',
  transfer_out: 'Transferencia',
  transfer_in: 'Transferencia',
}

export function movementDetail(walletName: string, op: Pick<WalletOperation, 'kind' | 'description' | 'counterparty'>): string {
  if (op.kind === 'qr_payment') return [walletName, 'Pago con QR', op.counterparty].filter(Boolean).join(' · ')
  return `${walletName} · ${op.counterparty ?? op.description}`
}

/** "Rendimientos Naranja X - Luis"; without a holder name, the account's last 4 digits. */
export function yieldDetail(walletName: string, holder: string | null | undefined, accountLast4: string): string {
  const name = holder?.trim()
  return name ? `Rendimientos ${walletName} - ${name}` : `Rendimientos ${walletName} ···${accountLast4}`
}

/** Category whose keywords appear as whole words in the text, or null. */
export function categoryFromKeywords(text: string): string | null {
  const padded = ` ${nameWords(text).join(' ')} `
  let best: string | null = null
  let bestScore = 0
  for (const [category, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    const score = keywords.filter((k) => padded.includes(` ${nameWords(k).join(' ')} `)).length
    if (score > bestScore) {
      best = category
      bestScore = score
    }
  }
  return best
}

function isDeleted(m: MovementRow): boolean {
  return m.deleted === true || m.deleted === 1
}

export async function applyOperations(ops: PendingOperation[], store: ApplyStore, ctx: ApplyContext): Promise<AppliedOperation[]> {
  const results: AppliedOperation[] = []
  const linkedNow = new Set<string>()

  const base = (tipo: MovementType) => ({
    household_id: ctx.householdId,
    tipo,
    created_by: null,
    created_by_nombre: ctx.walletName,
    origen: WALLET_ORIGIN,
    editado_manual: false,
    updated_at: ctx.nowIso,
    deleted: 0 as const,
  })

  // --- Payments and transfers ---
  for (const op of ops) {
    if (op.decision !== 'cargada' || op.kind === 'yield') continue
    const tipo: MovementType = op.direction === 'in' ? 'ingreso' : 'gasto'
    const monto = centsToAmount(op.amountCents)
    const found = await store.manualCandidates(tipo, monto, shiftDays(op.date, -LINK_WINDOW_DAYS), shiftDays(op.date, LINK_WINDOW_DAYS))
    const alive = found.filter((m) => !isDeleted(m) && m.origen !== WALLET_ORIGIN && !linkedNow.has(m.id))
    const linked = await store.linkedMovementIds(alive.map((m) => m.id))
    const candidates = alive.filter((m) => !linked.has(m.id))
    const key = counterpartyKey(op.counterparty)

    if (candidates.length === 1) {
      const manual = candidates[0]
      linkedNow.add(manual.id)
      if (key && manual.categoria && manual.categoria !== UNCATEGORIZED && !(await store.ruleCategory(key))) {
        await store.learnRule(key, op.counterparty!, manual.categoria)
      }
      results.push({ id: op.id, decision: 'vinculada', movementId: manual.id, reason: null })
      continue
    }

    // Category cascade.
    let categoria: string | null = key ? await store.ruleCategory(key) : null
    if (!categoria && candidates.length > 1) {
      const shared = new Set(candidates.map((c) => c.categoria))
      if (shared.size === 1) categoria = candidates[0].categoria
    }
    if (!categoria && op.counterparty) categoria = categoryFromKeywords(op.counterparty)
    const porCategorizar = !categoria || categoria === UNCATEGORIZED

    const movement: NewMovement = {
      ...base(tipo),
      id: ctx.newId(),
      fecha: op.date,
      categoria: categoria ?? UNCATEGORIZED,
      detalle: movementDetail(ctx.walletName, op),
      monto,
      forma_pago: PAYMENT_METHOD[op.kind] ?? null,
      por_categorizar: porCategorizar,
      posible_duplicado: candidates.length > 1,
    }
    await store.insertMovement(movement)
    results.push({
      id: op.id,
      decision: 'cargada',
      movementId: movement.id,
      reason: candidates.length > 1 ? `Posible duplicado: ${candidates.length} movimientos manuales parecidos` : null,
    })
  }

  // --- Yields: one income per account and month ---
  const groups = new Map<string, PendingOperation[]>()
  for (const op of ops) {
    if (op.decision !== 'cargada' || op.kind !== 'yield') continue
    const k = `${op.wallet}|${op.accountLast4}|${op.date.slice(0, 7)}`
    groups.set(k, [...(groups.get(k) ?? []), op])
  }
  for (const [k, group] of groups) {
    const [wallet, last4, month] = k.split('|')
    const previous = await store.appliedYields(wallet as WalletId, last4, month)
    const totalCents = [...previous, ...group].reduce((s, y) => s + y.amountCents, 0)
    const lastDate = [...previous, ...group].map((y) => y.date).sort().pop()!
    const existingId = previous.find((p) => p.movementId)?.movementId ?? null
    const existing = existingId ? await store.getMovement(existingId) : null
    const detalle = yieldDetail(ctx.walletName, ctx.accountHolders?.[last4], last4)

    let movementId: string | null
    let decision: Decision = 'cargada'
    let reason: string | null = null
    if (existing && isDeleted(existing)) {
      movementId = existing.id
      decision = 'ignorada'
      reason = 'El rendimiento del mes fue borrado: no se vuelve a cargar'
    } else if (existing && existing.editado_manual) {
      movementId = existing.id
      decision = 'revisar'
      reason = 'El rendimiento del mes fue editado a mano: sumalo vos'
    } else if (existing) {
      movementId = existing.id
      await store.updateMovement(existing.id, { monto: centsToAmount(totalCents), fecha: lastDate, detalle, updated_at: ctx.nowIso })
    } else {
      movementId = ctx.newId()
      await store.insertMovement({
        ...base('ingreso'),
        id: movementId,
        fecha: lastDate,
        categoria: YIELD_CATEGORY,
        detalle,
        monto: centsToAmount(totalCents),
        forma_pago: null,
        por_categorizar: false,
        posible_duplicado: false,
      })
    }
    for (const op of group) results.push({ id: op.id, decision, movementId, reason })
  }

  // Everything that was not a 'cargada' proposal keeps its decision.
  const done = new Set(results.map((r) => r.id))
  for (const op of ops) if (!done.has(op.id)) results.push({ id: op.id, decision: op.decision, movementId: null, reason: op.reason })
  return results
}

// ---------- In-memory store (tests) ----------

export class InMemoryApplyStore implements ApplyStore {
  movements: Array<MovementRow & Partial<NewMovement>> = []
  /** Applied operations: movement links and yields. */
  operations: Array<{ wallet: WalletId; accountLast4: string; kind: OperationKind; date: string; amountCents: number; movementId: string | null }> = []
  rules = new Map<string, string>()

  async manualCandidates(tipo: MovementType, monto: number, from: string, to: string) {
    return this.movements.filter((m) => m.tipo === tipo && Math.abs(m.monto - monto) < 0.005 && m.fecha >= from && m.fecha <= to && !isDeleted(m) && m.origen !== WALLET_ORIGIN)
  }
  async linkedMovementIds(ids: string[]) {
    return new Set(this.operations.map((o) => o.movementId).filter((id): id is string => !!id && ids.includes(id)))
  }
  async appliedYields(wallet: WalletId, accountLast4: string, month: string) {
    return this.operations.filter((o) => o.kind === 'yield' && o.wallet === wallet && o.accountLast4 === accountLast4 && o.date.startsWith(month))
  }
  async getMovement(id: string) {
    return this.movements.find((m) => m.id === id) ?? null
  }
  async insertMovement(m: NewMovement) {
    this.movements.push({ ...m })
  }
  async updateMovement(id: string, changes: MovementChanges) {
    const m = this.movements.find((x) => x.id === id)
    if (m) Object.assign(m, changes)
  }
  async ruleCategory(key: string) {
    return this.rules.get(key) ?? null
  }
  async learnRule(key: string, _counterparty: string, category: string) {
    if (!this.rules.has(key)) this.rules.set(key, category)
  }
  /** Records the outcome of applyOperations, as the Edge Function does in operaciones_billetera. */
  record(ops: PendingOperation[], results: AppliedOperation[]) {
    for (const r of results) {
      const op = ops.find((o) => o.id === r.id)!
      if (r.decision === 'cargada' || r.decision === 'vinculada') {
        this.operations.push({ wallet: op.wallet, accountLast4: op.accountLast4, kind: op.kind, date: op.date, amountCents: op.amountCents, movementId: r.movementId })
      }
    }
  }
}
