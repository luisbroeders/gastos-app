// ---------------------------------------------------------------------------
// Wallet PDF reports (Naranja X first): extraction, import bookkeeping and the
// Supabase-backed store for the pure logic in ../_shared/billeteras.
//
// Privacy: the PDF bytes live only in memory during the request. Only its
// SHA-256, the last 4 digits of each account and the parsed operations are
// stored. Nothing from the PDF is written to the logs.
// ---------------------------------------------------------------------------

import { getDocumentProxy } from 'npm:unpdf@3.1.0'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { adapterById, detectWallet, pdfToLines, WalletParseError, type WalletReport } from '../_shared/billeteras/index.ts'
import {
  applyOperations,
  classify,
  type AppliedOperation,
  type ApplyStore,
  type ClassifiedOperation,
  type MovementChanges,
  type MovementRow,
  type MovementType,
  type NewMovement,
  type PendingOperation,
  yieldDetail,
} from '../_shared/billeteras/walletImport.ts'
import type { OperationKind, WalletId } from '../_shared/billeteras/types.ts'

export interface IncomingPdf {
  origin: 'email' | 'manual'
  messageId: string | null
  attachmentIndex: number | null
  subject: string | null
  fileName: string | null
  receivedAt: string | null
  pdf: Uint8Array
}

export interface ImportSummary {
  import_id: string | null
  estado: 'en_prueba' | 'aplicada' | 'error' | 'duplicada' | 'simulada'
  billetera: string | null
  periodo: string | null
  error?: string
  decisiones?: Record<string, number>
  nuevas?: number
  ya_procesadas?: number
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function must<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`)
  return res.data
}

function countBy<T>(xs: T[], key: (x: T) => string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + 1
  return out
}

/** Default holder name of an account: the first name in the report header ("Luis Manuel Broeders" -> "Luis"). */
function firstName(holderName: string | null): string | null {
  const w = holderName?.trim().split(/\s+/)[0]
  return w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : null
}

/** Holder name of each account of a wallet, by last 4 digits. */
async function accountHolders(db: SupabaseClient, householdId: string, wallet: string): Promise<Record<string, string | null>> {
  const rows = must(
    await db.from('cuentas_billetera').select('cuenta_ultimos4, titular').eq('household_id', householdId).eq('billetera', wallet),
    'cuentas_billetera',
  )
  return Object.fromEntries((rows ?? []).map((r) => [r.cuenta_ultimos4 as string, (r.titular as string | null) ?? null]))
}

function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

// ---------- Store backed by Supabase (service role) ----------

export class SupabaseApplyStore implements ApplyStore {
  constructor(private db: SupabaseClient, private householdId: string) {}

  async manualCandidates(tipo: MovementType, monto: number, from: string, to: string): Promise<MovementRow[]> {
    const rows = must(
      await this.db
        .from('movimientos')
        .select('id, fecha, monto, tipo, categoria, detalle, forma_pago, origen, editado_manual, deleted')
        .eq('household_id', this.householdId)
        .eq('tipo', tipo)
        .eq('monto', monto)
        .eq('deleted', 0)
        .neq('origen', 'billetera')
        .gte('fecha', from)
        .lte('fecha', to),
      'movimientos',
    )
    return (rows ?? []).map((r) => ({ ...r, monto: Number(r.monto) }))
  }

  async linkedMovementIds(ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set()
    const rows = must(
      await this.db.from('operaciones_billetera').select('movimiento_id').eq('household_id', this.householdId).in('movimiento_id', ids),
      'operaciones_billetera',
    )
    return new Set((rows ?? []).map((r) => r.movimiento_id as string))
  }

  async appliedYields(wallet: WalletId, accountLast4: string, month: string) {
    const rows = must(
      await this.db
        .from('operaciones_billetera')
        .select('monto, fecha, movimiento_id')
        .eq('household_id', this.householdId)
        .eq('billetera', wallet)
        .eq('cuenta_ultimos4', accountLast4)
        .eq('tipo_operacion', 'yield')
        .eq('estado', 'aplicada')
        .eq('decision', 'cargada')
        .gte('fecha', `${month}-01`)
        .lte('fecha', monthEnd(month)),
      'operaciones_billetera',
    )
    return (rows ?? []).map((r) => ({ amountCents: Math.round(Number(r.monto) * 100), date: r.fecha as string, movementId: r.movimiento_id as string | null }))
  }

  async getMovement(id: string): Promise<MovementRow | null> {
    const rows = must(
      await this.db
        .from('movimientos')
        .select('id, fecha, monto, tipo, categoria, detalle, forma_pago, origen, editado_manual, deleted')
        .eq('household_id', this.householdId)
        .eq('id', id)
        .limit(1),
      'movimientos',
    )
    const r = rows?.[0]
    return r ? { ...r, monto: Number(r.monto) } : null
  }

  async insertMovement(m: NewMovement): Promise<void> {
    must(await this.db.from('movimientos').insert(m), 'movimientos')
  }

  async updateMovement(id: string, changes: MovementChanges): Promise<void> {
    must(await this.db.from('movimientos').update(changes).eq('household_id', this.householdId).eq('id', id), 'movimientos')
  }

  async ruleCategory(key: string): Promise<string | null> {
    const rows = must(
      await this.db.from('reglas_contraparte').select('categoria').eq('household_id', this.householdId).eq('clave', key).eq('deleted', 0).limit(1),
      'reglas_contraparte',
    )
    return rows?.[0]?.categoria ?? null
  }

  async learnRule(key: string, counterparty: string, category: string): Promise<void> {
    // A concurrent rule for the same key loses quietly (unique index on active rules).
    await this.db.from('reglas_contraparte').insert({
      id: crypto.randomUUID(),
      household_id: this.householdId,
      clave: key,
      contraparte: counterparty,
      categoria: category,
      origen: 'aprendida',
    })
  }
}

// ---------- Operation rows <-> pure types ----------

interface OperationRow {
  id: string
  billetera: string
  cuenta_ultimos4: string
  moneda: 'ARS' | 'USD'
  nro_operacion: string
  fecha: string
  descripcion: string
  contraparte: string | null
  tipo_operacion: OperationKind
  sentido: 'in' | 'out'
  monto: number | string
  decision: ClassifiedOperation['decision']
  estado: 'pendiente' | 'aplicada'
  movimiento_id: string | null
  motivo: string | null
  importacion_id: string
}

const OPERATION_COLUMNS =
  'id, billetera, cuenta_ultimos4, moneda, nro_operacion, fecha, descripcion, contraparte, tipo_operacion, sentido, monto, decision, estado, movimiento_id, motivo, importacion_id'

function toPending(r: OperationRow): PendingOperation {
  return {
    id: r.id,
    wallet: r.billetera as WalletId,
    accountLast4: r.cuenta_ultimos4,
    currency: r.moneda,
    operationNumber: r.nro_operacion,
    date: r.fecha,
    description: r.descripcion,
    counterparty: r.contraparte,
    kind: r.tipo_operacion,
    direction: r.sentido,
    amountCents: Math.round(Number(r.monto) * 100),
    balanceCents: 0, // not stored, not needed to apply
    decision: r.decision,
    reason: r.motivo,
  }
}

/** Runs the pure apply logic on stored pending operations and saves the outcome. */
async function applyRows(db: SupabaseClient, householdId: string, rows: OperationRow[]): Promise<AppliedOperation[]> {
  if (rows.length === 0) return []
  const ops = rows.map(toPending)
  const walletName = adapterById(ops[0].wallet)?.displayName ?? ops[0].wallet
  const store = new SupabaseApplyStore(db, householdId)
  const nowIso = new Date().toISOString()
  const holders = await accountHolders(db, householdId, ops[0].wallet)
  const results = await applyOperations(ops, store, { householdId, walletName, accountHolders: holders, nowIso, newId: () => crypto.randomUUID() })
  for (const r of results) {
    must(
      await db
        .from('operaciones_billetera')
        .update({ decision: r.decision, movimiento_id: r.movementId, motivo: r.reason, estado: 'aplicada', updated_at: nowIso })
        .eq('household_id', householdId)
        .eq('id', r.id),
      'operaciones_billetera',
    )
  }
  return results
}

async function refreshImportState(db: SupabaseClient, householdId: string, importId: string): Promise<'en_prueba' | 'aplicada'> {
  const rows = must(
    await db.from('operaciones_billetera').select('decision, estado').eq('household_id', householdId).eq('importacion_id', importId),
    'operaciones_billetera',
  )
  const pending = (rows ?? []).some((r) => r.estado === 'pendiente')
  const estado = pending ? 'en_prueba' : 'aplicada'
  const { data: current } = await db.from('importaciones_billetera').select('resumen').eq('id', importId).single()
  must(
    await db
      .from('importaciones_billetera')
      .update({
        estado,
        resumen: { ...(current?.resumen ?? {}), decisiones: countBy(rows ?? [], (r) => r.decision) },
        updated_at: new Date().toISOString(),
      })
      .eq('household_id', householdId)
      .eq('id', importId),
    'importaciones_billetera',
  )
  return estado
}

// ---------- Ingest a PDF ----------

async function extract(pdfBytes: Uint8Array) {
  // unpdf may detach the buffer it gets: pass a copy so the caller's bytes stay usable.
  const pdf = await getDocumentProxy(new Uint8Array(pdfBytes))
  const lines = await pdfToLines(pdf)
  const info = ((await pdf.getMetadata())?.info ?? {}) as Record<string, unknown>
  return { lines, creationDate: typeof info.CreationDate === 'string' ? info.CreationDate : null }
}

export async function ingestPdf(db: SupabaseClient, householdId: string, input: IncomingPdf, dryRun: boolean): Promise<ImportSummary> {
  const sha = await sha256Hex(input.pdf)

  // A failed import of this same PDF or mail attachment holds nothing (no operations):
  // it is replaced, so a fixed parser can retry it.
  if (!dryRun) {
    must(await db.from('importaciones_billetera').delete().eq('household_id', householdId).eq('pdf_sha256', sha).eq('estado', 'error'), 'importaciones_billetera')
    if (input.messageId !== null) {
      must(
        await db
          .from('importaciones_billetera')
          .delete()
          .eq('household_id', householdId)
          .eq('gmail_message_id', input.messageId)
          .eq('adjunto_indice', input.attachmentIndex ?? 0)
          .eq('estado', 'error'),
        'importaciones_billetera',
      )
    }
  }

  // Same PDF (or same mail attachment) already processed: nothing to do.
  const dup = must(
    await db.from('importaciones_billetera').select('id, estado, billetera, periodo').eq('household_id', householdId).eq('pdf_sha256', sha).neq('estado', 'error').limit(1),
    'importaciones_billetera',
  )
  if (dup?.[0]) return { import_id: dup[0].id, estado: 'duplicada', billetera: dup[0].billetera, periodo: dup[0].periodo }
  if (input.messageId !== null) {
    const same = must(
      await db
        .from('importaciones_billetera')
        .select('id, billetera, periodo')
        .eq('household_id', householdId)
        .eq('gmail_message_id', input.messageId)
        .eq('adjunto_indice', input.attachmentIndex ?? 0)
        .neq('estado', 'error')
        .limit(1),
      'importaciones_billetera',
    )
    if (same?.[0]) return { import_id: same[0].id, estado: 'duplicada', billetera: same[0].billetera, periodo: same[0].periodo }
  }

  const importRow = {
    household_id: householdId,
    origen: input.origin,
    gmail_message_id: input.messageId,
    adjunto_indice: input.attachmentIndex,
    asunto: input.subject?.slice(0, 200) ?? null,
    nombre_archivo: input.fileName?.slice(0, 200) ?? null,
    recibido_at: input.receivedAt,
    pdf_sha256: sha,
  }
  const saveError = async (billetera: string | null, error: string): Promise<ImportSummary> => {
    if (dryRun) return { import_id: null, estado: 'simulada', billetera, periodo: null, error }
    const row = must(await db.from('importaciones_billetera').insert({ ...importRow, billetera, estado: 'error', error }).select('id').single(), 'importaciones_billetera')
    return { import_id: row.id, estado: 'error', billetera, periodo: null, error }
  }

  let report: WalletReport
  let walletId: string | null = null
  try {
    const { lines, creationDate } = await extract(input.pdf)
    const adapter = detectWallet(lines)
    if (!adapter) return await saveError(null, 'El PDF no es un reporte de billetera conocido.')
    walletId = adapter.id
    report = adapter.parse(lines, { fileName: input.fileName, creationDate, mailDate: input.receivedAt })
  } catch (e) {
    const msg = e instanceof WalletParseError ? `Reporte inválido (no se cargó nada): ${e.issues.join(' · ')}` : 'No se pudo leer el PDF.'
    return await saveError(walletId, msg.slice(0, 2000))
  }

  const periodo = `${report.period.year}-${String(report.period.month).padStart(2, '0')}`
  const holders = must(await db.from('titulares_propios').select('nombre').eq('household_id', householdId).eq('deleted', 0), 'titulares_propios')
  const classified = classify(report, (holders ?? []).map((h) => h.nombre as string))

  // Operations already stored (earlier report of the same month) are skipped,
  // so a movement the user deleted or edited is never brought back.
  const known = new Set<string>()
  for (const acc of report.accounts) {
    const numbers = acc.operations.map((o) => o.operationNumber)
    if (numbers.length === 0) continue
    const rows = must(
      await db
        .from('operaciones_billetera')
        .select('nro_operacion')
        .eq('household_id', householdId)
        .eq('billetera', report.wallet)
        .eq('cuenta_ultimos4', acc.accountLast4)
        .in('nro_operacion', numbers),
      'operaciones_billetera',
    )
    for (const r of rows ?? []) known.add(`${acc.accountLast4}|${r.nro_operacion}`)
  }
  const fresh = classified.filter((o) => !known.has(`${o.accountLast4}|${o.operationNumber}`))
  const totals = report.accounts.map((a) => ({
    moneda: a.currency,
    cuenta: a.accountLast4,
    inicial: a.openingCents / 100,
    ingresos: a.totalInCents / 100,
    egresos: a.totalOutCents / 100,
    final: a.closingCents / 100,
    operaciones: a.operations.length,
  }))
  const base: ImportSummary = {
    import_id: null,
    estado: 'simulada',
    billetera: report.wallet,
    periodo,
    decisiones: countBy(fresh, (o) => o.decision),
    nuevas: fresh.length,
    ya_procesadas: classified.length - fresh.length,
  }
  if (dryRun) return base

  // Accounts: created on the first report, in test mode, named after the report holder.
  // A name the user already set is kept.
  const holder = firstName(report.holderName)
  for (const acc of report.accounts) {
    must(
      await db
        .from('cuentas_billetera')
        .upsert(
          { household_id: householdId, billetera: report.wallet, cuenta_ultimos4: acc.accountLast4, moneda: acc.currency, titular: holder },
          { onConflict: 'household_id,billetera,cuenta_ultimos4', ignoreDuplicates: true },
        ),
      'cuentas_billetera',
    )
    if (holder) {
      must(
        await db
          .from('cuentas_billetera')
          .update({ titular: holder })
          .eq('household_id', householdId)
          .eq('billetera', report.wallet)
          .eq('cuenta_ultimos4', acc.accountLast4)
          .is('titular', null),
        'cuentas_billetera',
      )
    }
  }
  const accounts = must(
    await db.from('cuentas_billetera').select('cuenta_ultimos4, carga_automatica, ultimo_periodo').eq('household_id', householdId).eq('billetera', report.wallet),
    'cuentas_billetera',
  )
  const automatic = new Set((accounts ?? []).filter((a) => a.carga_automatica).map((a) => a.cuenta_ultimos4 as string))

  const imp = must(
    await db
      .from('importaciones_billetera')
      .insert({ ...importRow, billetera: report.wallet, periodo, estado: 'en_prueba', resumen: { cuentas: totals, ya_procesadas: base.ya_procesadas } })
      .select('id')
      .single(),
    'importaciones_billetera',
  )
  const importId = imp.id as string

  let stored: OperationRow[] = []
  if (fresh.length) {
    stored = must(
      await db
        .from('operaciones_billetera')
        .insert(
          fresh.map((o) => ({
            household_id: householdId,
            importacion_id: importId,
            billetera: o.wallet,
            cuenta_ultimos4: o.accountLast4,
            moneda: o.currency,
            nro_operacion: o.operationNumber,
            fecha: o.date,
            descripcion: o.description,
            contraparte: o.counterparty,
            tipo_operacion: o.kind,
            sentido: o.direction,
            monto: o.amountCents / 100,
            decision: o.decision,
            estado: 'pendiente',
            motivo: o.reason,
          })),
        )
        .select(OPERATION_COLUMNS),
      'operaciones_billetera',
    ) as OperationRow[]
  }

  // Accounts with automatic loading are applied right away; the rest wait for a confirmation.
  await applyRows(db, householdId, stored.filter((r) => automatic.has(r.cuenta_ultimos4)))
  const estado = await refreshImportState(db, householdId, importId)

  const now = new Date().toISOString()
  for (const acc of report.accounts) {
    const prev = (accounts ?? []).find((a) => a.cuenta_ultimos4 === acc.accountLast4)?.ultimo_periodo as string | null
    must(
      await db
        .from('cuentas_billetera')
        .update({ ultimo_reporte_at: now, ultimo_periodo: !prev || prev < periodo ? periodo : prev, updated_at: now })
        .eq('household_id', householdId)
        .eq('billetera', report.wallet)
        .eq('cuenta_ultimos4', acc.accountLast4),
      'cuentas_billetera',
    )
  }
  return { ...base, import_id: importId, estado }
}

// ---------- User actions (from the app) ----------

/** Applies every pending operation of an import (test mode confirmation). */
export async function confirmImport(db: SupabaseClient, householdId: string, importId: string) {
  const rows = must(
    await db.from('operaciones_billetera').select(OPERATION_COLUMNS).eq('household_id', householdId).eq('importacion_id', importId).eq('estado', 'pendiente'),
    'operaciones_billetera',
  ) as OperationRow[]
  const results = await applyRows(db, householdId, rows)
  const estado = await refreshImportState(db, householdId, importId)
  return { import_id: importId, estado, decisiones: countBy(results, (r) => r.decision) }
}

/** Rejects an import in test mode: its pending operations are kept as 'ignorada' so later reports skip them. */
export async function discardImport(db: SupabaseClient, householdId: string, importId: string) {
  const now = new Date().toISOString()
  must(
    await db
      .from('operaciones_billetera')
      .update({ decision: 'ignorada', estado: 'aplicada', motivo: 'Importación descartada', updated_at: now })
      .eq('household_id', householdId)
      .eq('importacion_id', importId)
      .eq('estado', 'pendiente'),
    'operaciones_billetera',
  )
  must(
    await db.from('importaciones_billetera').update({ estado: 'descartada', updated_at: now }).eq('household_id', householdId).eq('id', importId),
    'importaciones_billetera',
  )
  return { import_id: importId, estado: 'descartada' }
}

/** "Cargar igual": loads an operation that was not loaded (own transfer, to review, ignored). */
export async function forceLoad(db: SupabaseClient, householdId: string, operationId: string) {
  const rows = must(
    await db.from('operaciones_billetera').select(OPERATION_COLUMNS).eq('household_id', householdId).eq('id', operationId).limit(1),
    'operaciones_billetera',
  ) as OperationRow[]
  const row = rows[0]
  if (!row) throw new UserError('La operación no existe.')
  if (row.movimiento_id && (row.decision === 'cargada' || row.decision === 'vinculada')) throw new UserError('La operación ya está cargada.')
  const [result] = await applyRows(db, householdId, [{ ...row, decision: 'cargada', movimiento_id: null }])
  await refreshImportState(db, householdId, row.importacion_id)
  return result
}

const MAX_HOLDER_CHARS = 40

/**
 * Sets the holder name of an account and renames its monthly yield movements
 * (except the ones the user edited or deleted).
 */
export async function renameAccount(db: SupabaseClient, householdId: string, accountId: string, rawName: unknown) {
  const name = typeof rawName === 'string' ? rawName.trim().replace(/\s+/g, ' ') : ''
  if (!name) throw new UserError('Escribí un nombre.')
  if (name.length > MAX_HOLDER_CHARS) throw new UserError(`El nombre puede tener hasta ${MAX_HOLDER_CHARS} caracteres.`)
  const rows = must(
    await db.from('cuentas_billetera').select('billetera, cuenta_ultimos4').eq('household_id', householdId).eq('id', accountId).limit(1),
    'cuentas_billetera',
  )
  const account = rows?.[0]
  if (!account) throw new UserError('La cuenta no existe.')
  const now = new Date().toISOString()
  must(
    await db.from('cuentas_billetera').update({ titular: name, updated_at: now }).eq('household_id', householdId).eq('id', accountId),
    'cuentas_billetera',
  )

  const ops = must(
    await db
      .from('operaciones_billetera')
      .select('movimiento_id')
      .eq('household_id', householdId)
      .eq('billetera', account.billetera)
      .eq('cuenta_ultimos4', account.cuenta_ultimos4)
      .eq('tipo_operacion', 'yield')
      .not('movimiento_id', 'is', null),
    'operaciones_billetera',
  )
  const ids = [...new Set((ops ?? []).map((o) => o.movimiento_id as string))]
  if (ids.length) {
    const walletName = adapterById(account.billetera)?.displayName ?? account.billetera
    must(
      await db
        .from('movimientos')
        .update({ detalle: yieldDetail(walletName, name, account.cuenta_ultimos4), updated_at: now })
        .eq('household_id', householdId)
        .in('id', ids)
        .eq('editado_manual', false)
        .eq('deleted', 0),
      'movimientos',
    )
  }
  return { titular: name, rendimientos: ids.length }
}

/** Error caused by the request (shown to the user as is, status 400). */
export class UserError extends Error {}
