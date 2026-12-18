// Wallet report imports, read online from Supabase. Imports, operations and
// accounts are written only by the Edge Function; the app reads them and asks
// the function for the actions (confirm, discard, "Cargar igual", upload a PDF).

import { supabase } from './supabaseClient'
import type { WalletAccountRow, WalletImportRow, WalletOperationRow } from './types'

const FUNCTION = 'ingest-tarjeta-email'

export const WALLET_NAMES: Record<string, string> = { naranjax: 'Naranja X', mercadopago: 'Mercado Pago' }

export function walletName(id: string | null): string {
  return id ? WALLET_NAMES[id] ?? id : 'Desconocida'
}

export async function listWalletAccounts(householdId: string): Promise<WalletAccountRow[]> {
  const { data, error } = await supabase
    .from('cuentas_billetera')
    .select('id, billetera, cuenta_ultimos4, moneda, titular, carga_automatica, ultimo_reporte_at, ultimo_periodo')
    .eq('household_id', householdId)
    .order('billetera')
  if (error) throw new Error(error.message)
  return data ?? []
}

export async function setAutomaticLoading(accountId: string, value: boolean) {
  const { error } = await supabase
    .from('cuentas_billetera')
    .update({ carga_automatica: value, updated_at: new Date().toISOString() })
    .eq('id', accountId)
  if (error) throw new Error(error.message)
}

export async function listWalletImports(householdId: string, limit = 30): Promise<WalletImportRow[]> {
  const { data, error } = await supabase
    .from('importaciones_billetera')
    .select('id, billetera, origen, asunto, nombre_archivo, recibido_at, periodo, estado, error, resumen, created_at')
    .eq('household_id', householdId)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(error.message)
  return data ?? []
}

export async function listWalletOperations(importId: string): Promise<WalletOperationRow[]> {
  const { data, error } = await supabase
    .from('operaciones_billetera')
    .select('id, importacion_id, cuenta_ultimos4, moneda, nro_operacion, fecha, descripcion, contraparte, tipo_operacion, sentido, monto, decision, estado, movimiento_id, motivo')
    .eq('importacion_id', importId)
    .order('fecha')
    .order('nro_operacion')
  if (error) throw new Error(error.message)
  return (data ?? []).map((o) => ({ ...o, monto: Number(o.monto) }))
}

/** Counterparty of the wallet operation linked to each movement (for the batch categorization screen). */
export async function counterpartiesOfMovements(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from('operaciones_billetera')
      .select('movimiento_id, contraparte')
      .in('movimiento_id', ids.slice(i, i + 200))
    if (error) throw new Error(error.message)
    for (const r of data ?? []) if (r.movimiento_id && r.contraparte) out.set(r.movimiento_id, r.contraparte)
  }
  return out
}

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(FUNCTION, { body })
  if (error) {
    // The function answers { error } with a readable message: show it when there is one.
    const ctx = (error as { context?: Response }).context
    const detail = ctx && typeof ctx.json === 'function' ? await ctx.json().catch(() => null) : null
    throw new Error(detail?.error ?? error.message)
  }
  return data as T
}

export function confirmImport(importId: string) {
  return invoke<{ estado: string }>({ action: 'confirmar', import_id: importId })
}

export function discardImport(importId: string) {
  return invoke<{ estado: string }>({ action: 'descartar', import_id: importId })
}

/** Sets the account holder name; the function also renames the account's yield movements. */
export function renameWalletAccount(accountId: string, titular: string) {
  return invoke<{ titular: string; rendimientos: number }>({ action: 'renombrar_cuenta', cuenta_id: accountId, titular })
}

export function forceLoadOperation(operationId: string) {
  return invoke<{ decision: string }>({ action: 'cargar_igual', operacion_id: operationId })
}

/** Manual upload: the PDF goes to the Edge Function, which parses it and never stores it. */
export async function uploadWalletPdf(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return invoke<{ estado: string; error?: string; billetera: string | null; periodo: string | null }>({
    action: 'subir_pdf',
    nombre_archivo: file.name,
    pdf_base64: btoa(bin),
  })
}
