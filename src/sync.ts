import { supabase } from './supabaseClient'
import { db } from './db'
import type { Movimiento, Categoria, CompraTarjeta, TarjetaCierre, RevisionTarjeta, TarjetaAlias, OwnHolder, CounterpartyRule } from './types'
import { counterpartyKey } from '../supabase/functions/_shared/billeteras/text'
import type { Table } from 'dexie'

interface Sincronizable {
  id: string
  household_id: string
  updated_at: string
  deleted: 0 | 1
  synced: 0 | 1
}

const LAST_PULL_KEY = (tabla: string, householdId: string) => `last_pull_${tabla}_${householdId}`
const ULTIMA_SYNC_KEY = (householdId: string) => `ultima_sync_${householdId}`
const EVENTO_SYNC = 'gastos-sync-actualizada'

function getLastPull(tabla: string, householdId: string): string {
  return localStorage.getItem(LAST_PULL_KEY(tabla, householdId)) ?? '1970-01-01T00:00:00.000Z'
}

function setLastPull(tabla: string, householdId: string, iso: string) {
  localStorage.setItem(LAST_PULL_KEY(tabla, householdId), iso)
}

/** Fecha/hora (ISO) de la última sincronización exitosa, o null si nunca sincronizó en este dispositivo. */
export function getUltimaSync(householdId: string): string | null {
  return localStorage.getItem(ULTIMA_SYNC_KEY(householdId))
}

function setUltimaSync(householdId: string) {
  const ahora = new Date().toISOString()
  localStorage.setItem(ULTIMA_SYNC_KEY(householdId), ahora)
  // Evento propio para que la UI (el indicador de "última sync") se actualice
  // en el momento, sea que la sincronización haya sido automática o manual.
  window.dispatchEvent(new CustomEvent(EVENTO_SYNC, { detail: { householdId, fecha: ahora } }))
}

/** Nombre del evento que dispara cada sincronización exitosa (útil para suscribirse desde componentes). */
export const EVENTO_SYNC_ACTUALIZADA = EVENTO_SYNC

/** Sube a Supabase los registros locales todavía no sincronizados de una tabla. */
async function pushPendienteGenerico<T extends Sincronizable>(
  tabla: string,
  tablaLocal: Table<T, string>,
  normalizar: (r: T) => T = (r) => r
) {
  const pendientes = await tablaLocal.where('synced').equals(0).toArray()
  if (pendientes.length === 0) return { pushed: 0 }

  const rows = pendientes.map((r) => {
    const { synced, ...rest } = normalizar(r)
    return rest
  })
  const { error } = await supabase.from(tabla).upsert(rows as any[], { onConflict: 'id' })
  if (error) return { pushed: 0, error: error.message }

  await tablaLocal.bulkPut(pendientes.map((r) => ({ ...r, synced: 1 as const })))
  return { pushed: pendientes.length }
}

/**
 * Trae de Supabase los cambios (propios o del otro usuario) desde el último pull de esa tabla.
 *
 * Pagina explícitamente: Supabase/PostgREST limita cada respuesta a un máximo de filas
 * (por defecto 1000), así que una sola consulta no alcanza para households con muchos
 * movimientos (por ejemplo, después de una carga masiva). Sin paginar, el `since` quedaba
 * calculado sobre una página incompleta y el resto de las filas nunca se volvían a pedir
 * (sobre todo si comparten el mismo `updated_at`, como pasa con filas insertadas en el
 * mismo lote), dejando el saldo local desincronizado de forma persistente.
 */
async function pullRemotoGenerico<T extends Sincronizable>(
  tabla: string,
  tablaLocal: Table<T, string>,
  householdId: string
) {
  const since = getLastPull(tabla, householdId)
  const PAGE_SIZE = 1000
  let offset = 0
  let totalPulled = 0
  let maxUpdatedAt = since

  while (true) {
    const { data, error } = await supabase
      .from(tabla)
      .select('*')
      .eq('household_id', householdId)
      .gt('updated_at', since)
      .order('updated_at', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1)

    if (error) return { pulled: totalPulled, error: error.message }
    if (!data || data.length === 0) break

    const registros = data.map((r) => ({ ...r, synced: 1 as const })) as T[]
    await tablaLocal.bulkPut(registros)
    totalPulled += data.length
    maxUpdatedAt = data.reduce((max, r) => (r.updated_at > max ? r.updated_at : max), maxUpdatedAt)

    if (data.length < PAGE_SIZE) break // última página: no hace falta pedir más
    offset += PAGE_SIZE
  }

  if (totalPulled > 0) setLastPull(tabla, householdId, maxUpdatedAt)
  return { pulled: totalPulled }
}

export async function pushPending() {
  return pushPendienteGenerico<Movimiento>('movimientos', db.movimientos, completeMovement)
}

/**
 * Defaults for the movimientos columns that older movements do not have. Always
 * uploaded: in a batch that mixes rows with and without a field, Supabase fills
 * the missing ones with null, and these columns do not accept null.
 */
function completeMovement(m: Movimiento): Movimiento {
  return {
    ...m,
    origen: m.origen ?? 'manual',
    por_categorizar: m.por_categorizar ?? false,
    editado_manual: m.editado_manual ?? false,
    posible_duplicado: m.posible_duplicado ?? false,
  }
}

export async function pullRemote(householdId: string) {
  return pullRemotoGenerico<Movimiento>('movimientos', db.movimientos, householdId)
}

/** Valores por defecto de los campos de compras_tarjeta que las compras viejas no tienen. */
function completarCompra(c: CompraTarjeta): CompraTarjeta {
  return {
    ...c,
    moneda: c.moneda ?? 'ARS',
    origen: c.origen ?? 'manual',
    cuotas_confirmadas: c.cuotas_confirmadas ?? true,
    editado_manual: c.editado_manual ?? false,
    tarjeta_last4: c.tarjeta_last4 ?? null,
    posible_duplicado: c.posible_duplicado ?? false,
  }
}

/** Push + pull de movimientos, categorías, compras con tarjeta y sus fechas de cierre. Falla en silencio si no hay conexión. */
export async function runSync(householdId: string) {
  if (!navigator.onLine) return
  try {
    await pushPendienteGenerico<Movimiento>('movimientos', db.movimientos, completeMovement)
    await pullRemotoGenerico<Movimiento>('movimientos', db.movimientos, householdId)
    await pushPendienteGenerico<OwnHolder>('titulares_propios', db.ownHolders)
    await pullRemotoGenerico<OwnHolder>('titulares_propios', db.ownHolders, householdId)
    await pushPendienteGenerico<CounterpartyRule>('reglas_contraparte', db.counterpartyRules)
    await pullRemotoGenerico<CounterpartyRule>('reglas_contraparte', db.counterpartyRules, householdId)
    await pushPendienteGenerico<Categoria>('categorias', db.categorias)
    await pullRemotoGenerico<Categoria>('categorias', db.categorias, householdId)
    // Los alias van antes que las compras: al subir uno nuevo, un trigger de Supabase completa
    // la tarjeta de las compras que llegaron por mail sin tarjeta, y así bajan en esta misma pasada.
    await pushPendienteGenerico<TarjetaAlias>('tarjetas_alias', db.tarjetasAlias)
    await pullRemotoGenerico<TarjetaAlias>('tarjetas_alias', db.tarjetasAlias, householdId)
    // Las compras cargadas antes de existir algunos campos no los tienen: se suben
    // siempre (si un lote mezcla filas con y sin un campo, Supabase completa con null
    // las que no lo traen, y estas columnas no admiten null).
    await pushPendienteGenerico<CompraTarjeta>('compras_tarjeta', db.comprasTarjeta, completarCompra)
    await pullRemotoGenerico<CompraTarjeta>('compras_tarjeta', db.comprasTarjeta, householdId)
    await pushPendienteGenerico<TarjetaCierre>('tarjetas_cierres', db.tarjetasCierres)
    await pullRemotoGenerico<TarjetaCierre>('tarjetas_cierres', db.tarjetasCierres, householdId)
    await pushPendienteGenerico<RevisionTarjeta>('revisiones_tarjeta', db.revisionesTarjeta)
    await pullRemotoGenerico<RevisionTarjeta>('revisiones_tarjeta', db.revisionesTarjeta, householdId)
    setUltimaSync(householdId)
  } catch {
    // sin conexión real o error transitorio: se reintenta en el próximo ciclo
  }
}

/**
 * Borra (soft-delete) un movimiento cargado mal. No se elimina físicamente:
 * se marca `deleted = 1` y se deja `synced = 0` para que el próximo sync lo
 * suba y desaparezca también del lado del otro usuario. Funciona offline
 * igual que una carga nueva (se sincroniza cuando vuelve la conexión).
 */
export async function borrarMovimiento(id: string, householdId: string) {
  const actual = await db.movimientos.get(id)
  if (!actual) return
  await db.movimientos.put({ ...actual, deleted: 1, updated_at: new Date().toISOString(), synced: 0 })
  runSync(householdId)
}

/**
 * Edita un movimiento ya cargado. Se guarda primero en local (funciona
 * offline) con `updated_at` nuevo y `synced = 0`, así el próximo sync lo sube
 * (upsert por id) y el otro usuario recibe la versión corregida. Si dos
 * personas editan el mismo movimiento a la vez, gana la última escritura.
 */
export async function editarMovimiento(cambios: Movimiento, householdId: string) {
  await db.movimientos.put({
    ...cambios,
    // Edited by hand: wallet imports never touch it again.
    editado_manual: true,
    // Picking a real category clears the "to categorize" badge.
    por_categorizar: cambios.por_categorizar && cambios.categoria === UNCATEGORIZED,
    // The user reviewed it: no longer flagged as a possible duplicate.
    posible_duplicado: false,
    updated_at: new Date().toISOString(),
    synced: 0,
  })
  runSync(householdId)
}

const UNCATEGORIZED = 'Sin categoría'

/**
 * Batch categorization of imported movements. With `learn`, also saves a rule
 * per counterparty so later imports get the category on their own.
 */
export async function categorizeMovements(
  items: Array<{ id: string; categoria: string; contraparte: string | null }>,
  householdId: string,
  learn: boolean
) {
  const now = new Date().toISOString()
  for (const item of items) {
    const current = await db.movimientos.get(item.id)
    if (!current) continue
    await db.movimientos.put({
      ...current,
      categoria: item.categoria,
      por_categorizar: item.categoria === UNCATEGORIZED,
      updated_at: now,
      synced: 0,
    })
    if (learn && item.contraparte && item.categoria !== UNCATEGORIZED) {
      await saveCounterpartyRule(householdId, item.contraparte, item.categoria, false)
    }
  }
  runSync(householdId)
}

// ---------- Own holders and counterparty rules (wallet imports) ----------

export async function saveOwnHolder(householdId: string, nombre: string, id?: string) {
  await db.ownHolders.put({
    id: id ?? crypto.randomUUID(),
    household_id: householdId,
    nombre: nombre.trim(),
    updated_at: new Date().toISOString(),
    deleted: 0,
    synced: 0,
  })
  runSync(householdId)
}

export async function deleteOwnHolder(id: string, householdId: string) {
  const current = await db.ownHolders.get(id)
  if (!current) return
  await db.ownHolders.put({ ...current, deleted: 1, updated_at: new Date().toISOString(), synced: 0 })
  runSync(householdId)
}

/**
 * Creates or updates the rule of a counterparty. Reuses the id of an existing
 * rule with the same key (even a deleted one) so the unique index never clashes.
 */
export async function saveCounterpartyRule(householdId: string, contraparte: string, categoria: string, sync = true) {
  const clave = counterpartyKey(contraparte)
  if (!clave) return
  const existing = await db.counterpartyRules.where('clave').equals(clave).and((r) => r.household_id === householdId).first()
  await db.counterpartyRules.put({
    id: existing?.id ?? crypto.randomUUID(),
    household_id: householdId,
    clave,
    contraparte: contraparte.trim(),
    categoria,
    origen: 'manual',
    updated_at: new Date().toISOString(),
    deleted: 0,
    synced: 0,
  })
  if (sync) runSync(householdId)
}

export async function deleteCounterpartyRule(id: string, householdId: string) {
  const current = await db.counterpartyRules.get(id)
  if (!current) return
  await db.counterpartyRules.put({ ...current, deleted: 1, updated_at: new Date().toISOString(), synced: 0 })
  runSync(householdId)
}

/** Crea o renombra una categoría (ABM). Funciona offline igual que el resto. */
export async function guardarCategoria(categoria: Categoria, householdId: string) {
  await db.categorias.put(categoria)
  runSync(householdId)
}

/** Borra (soft-delete) una categoría. Los movimientos ya cargados con ese texto no se tocan. */
export async function borrarCategoria(id: string, householdId: string) {
  const actual = await db.categorias.get(id)
  if (!actual) return
  await db.categorias.put({ ...actual, deleted: 1, updated_at: new Date().toISOString(), synced: 0 })
  runSync(householdId)
}

/** Crea una compra con tarjeta. No afecta el saldo (no es un movimiento de caja). */
export async function guardarCompraTarjeta(compra: CompraTarjeta, householdId: string) {
  await db.comprasTarjeta.put(compra)
  runSync(householdId)
}

/**
 * Edita una compra con tarjeta ya cargada: se guarda local y queda pendiente para el próximo sync.
 * Queda marcada como editada a mano (los avisos por mail ya no la modifican), con las
 * cuotas confirmadas y sin la marca de posible duplicado: quien la editó ya la revisó.
 */
export async function editarCompraTarjeta(cambios: CompraTarjeta, householdId: string) {
  await db.comprasTarjeta.put({
    ...cambios,
    editado_manual: true,
    cuotas_confirmadas: true,
    posible_duplicado: false,
    updated_at: new Date().toISOString(),
    synced: 0,
  })
  runSync(householdId)
}

/** Borra (soft-delete) una compra con tarjeta cargada mal. */
export async function borrarCompraTarjeta(id: string, householdId: string) {
  const actual = await db.comprasTarjeta.get(id)
  if (!actual) return
  await db.comprasTarjeta.put({ ...actual, deleted: 1, updated_at: new Date().toISOString(), synced: 0 })
  runSync(householdId)
}

/**
 * Guarda las fechas de cierre de una tarjeta (una fila por tarjeta). Si ya
 * existía una fila para esa tarjeta la actualiza (mismo id); si no, crea una
 * nueva. Esto evita duplicados si el usuario edita las fechas más de una vez.
 */
export async function guardarTarjetaCierre(
  householdId: string,
  tarjeta: string,
  cierreAnterior: string | null,
  cierreProximo: string | null
) {
  const existente = await db.tarjetasCierres
    .where('household_id')
    .equals(householdId)
    .and((t) => t.tarjeta === tarjeta && t.deleted === 0)
    .first()

  const registro: TarjetaCierre = {
    id: existente?.id ?? crypto.randomUUID(),
    household_id: householdId,
    tarjeta,
    cierre_anterior: cierreAnterior,
    cierre_proximo: cierreProximo,
    updated_at: new Date().toISOString(),
    deleted: 0,
    synced: 0,
  }
  await db.tarjetasCierres.put(registro)
  runSync(householdId)
}
/**
 * Guarda una revisión de resumen. Hay una sola por tarjeta y por resumen
 * (mismo cierre actual): si ya existe, se reutiliza su id y se pisan sus datos
 * (las confirmaciones manuales empiezan de cero porque cambió el contenido).
 */
export async function guardarRevisionTarjeta(revision: RevisionTarjeta, householdId: string) {
  const existente = await db.revisionesTarjeta
    .where('household_id')
    .equals(householdId)
    .and((r) => r.deleted === 0 && r.tarjeta === revision.tarjeta && r.cierre_actual === revision.cierre_actual)
    .first()
  await db.revisionesTarjeta.put({
    ...revision,
    id: existente?.id ?? revision.id,
    updated_at: new Date().toISOString(),
    deleted: 0,
    synced: 0,
  })
  runSync(householdId)
}

/** Marca o desmarca un ítem como confirmado a mano dentro de una revisión (pasa de "A revisar" a "Coincidencias" y viceversa). */
export async function confirmarEnRevision(revisionId: string, clave: string, confirmado: boolean, householdId: string) {
  const actual = await db.revisionesTarjeta.get(revisionId)
  if (!actual) return
  const set = new Set(actual.confirmados)
  if (confirmado) set.add(clave)
  else set.delete(clave)
  await db.revisionesTarjeta.put({
    ...actual,
    confirmados: [...set],
    updated_at: new Date().toISOString(),
    synced: 0,
  })
  runSync(householdId)
}

/** Borra (soft-delete) una revisión. */
export async function borrarRevisionTarjeta(id: string, householdId: string) {
  const actual = await db.revisionesTarjeta.get(id)
  if (!actual) return
  await db.revisionesTarjeta.put({ ...actual, deleted: 1, updated_at: new Date().toISOString(), synced: 0 })
  runSync(householdId)
}

/**
 * Asigna los últimos 4 dígitos de una tarjeta a una tarjeta de la app. Si esa
 * terminación ya tuvo alias (aunque esté borrado) se reutiliza su id, para no
 * chocar con el índice único de la base. Al sincronizar, un trigger de Supabase
 * completa la tarjeta de las compras que habían llegado por mail sin tarjeta.
 */
export async function guardarAliasTarjeta(householdId: string, last4: string, tarjeta: string) {
  const existente = await db.tarjetasAlias
    .where('household_id')
    .equals(householdId)
    .and((a) => a.last4 === last4)
    .first()
  await db.tarjetasAlias.put({
    id: existente?.id ?? crypto.randomUUID(),
    household_id: householdId,
    last4,
    tarjeta,
    updated_at: new Date().toISOString(),
    deleted: 0,
    synced: 0,
  })
  await runSync(householdId)
}

/** Borra (soft-delete) un alias de tarjeta. Las compras ya cargadas no se tocan. */
export async function borrarAliasTarjeta(id: string, householdId: string) {
  const actual = await db.tarjetasAlias.get(id)
  if (!actual) return
  await db.tarjetasAlias.put({ ...actual, deleted: 1, updated_at: new Date().toISOString(), synced: 0 })
  runSync(householdId)
}

/** Arranca sincronización periódica + al reconectar. Devuelve función de limpieza. */
export function startSyncLoop(householdId: string, intervalMs = 30_000) {
  const tick = () => runSync(householdId)
  tick()
  const interval = setInterval(tick, intervalMs)
  window.addEventListener('online', tick)
  return () => {
    clearInterval(interval)
    window.removeEventListener('online', tick)
  }
}
