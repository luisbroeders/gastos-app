// ---------------------------------------------------------------------------
// Edge Function: ingest-tarjeta-email
//
// Recibe desde Google Apps Script los mails de aviso de consumo con tarjeta y
// crea o vincula las compras en compras_tarjeta. El parseo y la unificación
// viven en ../_shared (código puro, con tests en Vitest).
//
// POST /functions/v1/ingest-tarjeta-email[?dry_run=1]
//   header  x-ingest-secret: <INGEST_SECRET>
//   body    { "mensajes": [ { message_id, from, subject, date_iso, html }, ... ] }   (hasta 25)
//
// Secrets (npx supabase secrets set ...):
//   INGEST_SECRET        secreto compartido con el script de Gmail
//   INGEST_HOUSEHOLD_ID  household donde se cargan las compras
// SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY los provee Supabase automáticamente.
//
// Se despliega con --no-verify-jwt: la autenticación es el secreto compartido.
// ---------------------------------------------------------------------------

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import {
  DIAS_VENTANA,
  procesarMensaje,
  StoreEnMemoria,
  type CambiosCompra,
  type CompraCandidata,
  type CompraNueva,
  type MensajeEntrante,
  type NotificacionNueva,
  type Resultado,
  type StoreAvisos,
} from '../_shared/unificarAviso.ts'

/** 'YYYY-MM-DD' corrida `dias` días. */
function sumarDias(fecha: string, dias: number): string {
  const [y, m, d] = fecha.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + dias)).toISOString().slice(0, 10)
}

const MAX_BODY_BYTES = 3 * 1024 * 1024
const MAX_HTML_CHARS = 512 * 1024
const MAX_LOTE = 25

// ---------- Store respaldado por Supabase (service role) ----------

class StoreSupabase implements StoreAvisos {
  constructor(private db: SupabaseClient, private householdId: string) {}

  async existeNotificacion(messageId: string): Promise<boolean> {
    const { data, error } = await this.db
      .from('notificaciones_tarjeta')
      .select('id')
      .eq('household_id', this.householdId)
      .eq('gmail_message_id', messageId)
      .limit(1)
    if (error) throw new Error(`notificaciones_tarjeta: ${error.message}`)
    return (data ?? []).length > 0
  }

  async aliasDe(last4: string): Promise<string | null> {
    const { data, error } = await this.db
      .from('tarjetas_alias')
      .select('tarjeta')
      .eq('household_id', this.householdId)
      .eq('last4', last4)
      .eq('deleted', 0)
      .limit(1)
    if (error) throw new Error(`tarjetas_alias: ${error.message}`)
    return data?.[0]?.tarjeta ?? null
  }

  async comprasCandidatas(fecha: string): Promise<CompraCandidata[]> {
    const { data: compras, error } = await this.db
      .from('compras_tarjeta')
      .select('id, fecha, monto, moneda, tarjeta, tarjeta_last4, descripcion, cuotas, cuotas_confirmadas, editado_manual, origen, deleted')
      .eq('household_id', this.householdId)
      .gte('fecha', sumarDias(fecha, -DIAS_VENTANA))
      .lte('fecha', sumarDias(fecha, DIAS_VENTANA))
    if (error) throw new Error(`compras_tarjeta: ${error.message}`)
    if (!compras || compras.length === 0) return []

    const { data: avisos, error: e2 } = await this.db
      .from('notificaciones_tarjeta')
      .select('compra_id, fuente, hora, tarjeta_last4')
      .eq('household_id', this.householdId)
      .in('compra_id', compras.map((c) => c.id))
    if (e2) throw new Error(`notificaciones_tarjeta: ${e2.message}`)

    return compras.map((c) => ({
      id: c.id,
      fecha: c.fecha,
      monto: Number(c.monto), // numeric puede llegar como string
      moneda: c.moneda ?? 'ARS',
      tarjeta: c.tarjeta,
      tarjeta_last4: c.tarjeta_last4,
      descripcion: c.descripcion,
      cuotas: c.cuotas,
      cuotas_confirmadas: c.cuotas_confirmadas,
      editado_manual: c.editado_manual,
      origen: c.origen,
      deleted: c.deleted,
      avisos: (avisos ?? [])
        .filter((a) => a.compra_id === c.id)
        .map((a) => ({ fuente: a.fuente, hora: a.hora ? String(a.hora).slice(0, 5) : null, tarjeta_last4: a.tarjeta_last4 })),
    }))
  }

  async insertarNotificacion(n: NotificacionNueva): Promise<void> {
    const { error } = await this.db.from('notificaciones_tarjeta').insert(n)
    if (error) throw new Error(`notificaciones_tarjeta: ${error.message}`)
  }

  async borrarNotificacion(messageId: string): Promise<void> {
    await this.db.from('notificaciones_tarjeta').delete().eq('household_id', this.householdId).eq('gmail_message_id', messageId)
  }

  async insertarCompra(c: CompraNueva): Promise<void> {
    const { error } = await this.db.from('compras_tarjeta').insert(c)
    if (error) throw new Error(`compras_tarjeta: ${error.message}`)
  }

  async actualizarCompra(id: string, cambios: CambiosCompra): Promise<void> {
    const { error } = await this.db.from('compras_tarjeta').update(cambios).eq('household_id', this.householdId).eq('id', id)
    if (error) throw new Error(`compras_tarjeta: ${error.message}`)
  }
}

// ---------- Dry run: lee de la base real, pero escribe en memoria ----------
// Así, dentro de un mismo lote, un aviso BBVA y su gemelo Prisma se aparean
// igual que en una corrida real, sin tocar la base.

class StoreSimulado implements StoreAvisos {
  private mem = new StoreEnMemoria()
  constructor(private real: StoreAvisos) {}

  async existeNotificacion(messageId: string) {
    return (await this.mem.existeNotificacion(messageId)) || (await this.real.existeNotificacion(messageId))
  }
  aliasDe(last4: string) {
    return this.real.aliasDe(last4)
  }
  async comprasCandidatas(fecha: string) {
    const reales = await this.real.comprasCandidatas(fecha)
    const simuladas = await this.mem.comprasCandidatas(fecha)
    const avisosSimulados = (id: string) =>
      this.mem.notificaciones
        .filter((n) => n.compra_id === id)
        .map((n) => ({ fuente: n.fuente, hora: n.hora, tarjeta_last4: n.tarjeta_last4 }))
    const porId = new Map<string, CompraCandidata>()
    for (const c of reales) porId.set(c.id, { ...c, avisos: [...c.avisos, ...avisosSimulados(c.id)] })
    for (const c of simuladas) porId.set(c.id, c)
    // Cambios simulados sobre compras reales (ej. cuotas confirmadas por un aviso anterior del lote).
    for (const [id, cambios] of this.cambios) {
      const c = porId.get(id)
      if (c) Object.assign(c, cambios)
    }
    return [...porId.values()]
  }
  private cambios = new Map<string, CambiosCompra>()
  insertarNotificacion(n: NotificacionNueva) {
    return this.mem.insertarNotificacion(n)
  }
  borrarNotificacion(messageId: string) {
    return this.mem.borrarNotificacion(messageId)
  }
  insertarCompra(c: CompraNueva) {
    return this.mem.insertarCompra(c)
  }
  async actualizarCompra(id: string, cambios: CambiosCompra) {
    if (this.mem.compras.some((c) => c.id === id)) return this.mem.actualizarCompra(id, cambios)
    this.cambios.set(id, { ...(this.cambios.get(id) ?? {}), ...cambios })
  }
}

// ---------- HTTP ----------

function respuesta(status: number, cuerpo: unknown): Response {
  return new Response(JSON.stringify(cuerpo, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

/** Comparación en tiempo constante (no revela por timing cuántos caracteres coinciden). */
function secretosIguales(a: string, b: string): boolean {
  let dif = a.length ^ b.length
  for (let i = 0; i < Math.max(a.length, b.length); i++) dif |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  return dif === 0
}

function validarMensaje(m: unknown): MensajeEntrante | string {
  if (!m || typeof m !== 'object') return 'mensaje inválido'
  const o = m as Record<string, unknown>
  for (const campo of ['message_id', 'from', 'subject', 'date_iso', 'html']) {
    if (typeof o[campo] !== 'string') return `falta el campo "${campo}"`
  }
  if ((o.html as string).length > MAX_HTML_CHARS) return 'el html del mail es demasiado grande'
  if (!Number.isFinite(Date.parse(o.date_iso as string))) return 'date_iso inválido'
  return {
    message_id: o.message_id as string,
    from: o.from as string,
    subject: o.subject as string,
    date_iso: o.date_iso as string,
    html: o.html as string,
  }
}

/** Resumen legible de lo que se hizo (o se haría, en dry run) con cada mail. */
function resumir(r: Resultado) {
  const a = r.accion
  const base = { message_id: r.message_id, accion: a.tipo, estado: r.notificacion?.estado ?? null, compra_id: r.notificacion?.compra_id ?? null }
  switch (a.tipo) {
    case 'crear_compra': {
      const c = a.compra
      return { ...base, compra: { fecha: c.fecha, descripcion: c.descripcion, monto: c.monto, moneda: c.moneda, tarjeta: c.tarjeta, cuotas: c.cuotas, cuotas_confirmadas: c.cuotas_confirmadas, posible_duplicado: c.posible_duplicado } }
    }
    case 'vincular':
      return { ...base, motivo: a.motivo, cambios: a.cambios }
    case 'registrado_sin_compra':
      return { ...base, motivo: a.motivo }
    default:
      return base
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return respuesta(405, { error: 'Usá POST.' })

  const secreto = Deno.env.get('INGEST_SECRET')
  const householdId = Deno.env.get('INGEST_HOUSEHOLD_ID')
  if (!secreto || !householdId) return respuesta(500, { error: 'Faltan los secrets INGEST_SECRET o INGEST_HOUSEHOLD_ID.' })
  if (!secretosIguales(req.headers.get('x-ingest-secret') ?? '', secreto)) return respuesta(401, { error: 'No autorizado.' })

  const largo = Number(req.headers.get('content-length') ?? '0')
  if (largo > MAX_BODY_BYTES) return respuesta(413, { error: 'Cuerpo demasiado grande.' })
  const texto = await req.text()
  if (texto.length > MAX_BODY_BYTES) return respuesta(413, { error: 'Cuerpo demasiado grande.' })

  let cuerpo: unknown
  try {
    cuerpo = JSON.parse(texto)
  } catch {
    return respuesta(400, { error: 'JSON inválido.' })
  }
  const lista = Array.isArray(cuerpo) ? cuerpo : (cuerpo as { mensajes?: unknown })?.mensajes
  if (!Array.isArray(lista)) return respuesta(400, { error: 'Se esperaba { "mensajes": [...] }.' })
  if (lista.length > MAX_LOTE) return respuesta(413, { error: `Máximo ${MAX_LOTE} mensajes por lote.` })

  const mensajes: MensajeEntrante[] = []
  for (const [i, m] of lista.entries()) {
    const v = validarMensaje(m)
    if (typeof v === 'string') return respuesta(400, { error: `Mensaje ${i}: ${v}.` })
    mensajes.push(v)
  }
  // En orden cronológico, para que la unificación vea los avisos como llegaron.
  mensajes.sort((a, b) => Date.parse(a.date_iso) - Date.parse(b.date_iso))

  const dryRun = new URL(req.url).searchParams.get('dry_run') === '1'
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const real = new StoreSupabase(db, householdId)
  const store: StoreAvisos = dryRun ? new StoreSimulado(real) : real

  const resultados: ReturnType<typeof resumir>[] = []
  for (const msg of mensajes) {
    try {
      const r = await procesarMensaje(store, msg, {
        householdId,
        ahoraIso: new Date().toISOString(),
        nuevoId: () => crypto.randomUUID(),
      })
      resultados.push(resumir(r))
    } catch (e) {
      // Se corta el lote: el script no avanza su marca de tiempo y reintenta en la próxima
      // corrida (los mails ya procesados vuelven como "ya_procesado").
      const error = e instanceof Error ? e.message : String(e)
      console.error('ingest-tarjeta-email', msg.message_id, error)
      return respuesta(500, { dry_run: dryRun, error, fallo_en: msg.message_id, resultados })
    }
  }
  return respuesta(200, { dry_run: dryRun, procesados: resultados.length, resultados })
})
