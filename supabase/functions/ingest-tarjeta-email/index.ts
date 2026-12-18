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
//
// Wallet PDF reports (see wallet.ts and docs/billeteras.md):
//   header  x-ingest-secret: <INGEST_SECRET>
//   body    { "adjuntos": [ { message_id, adjunto_indice, from, subject, date_iso, nombre_archivo, pdf_base64 } ] }
// Actions from the app (user JWT in Authorization; the user must belong to INGEST_HOUSEHOLD_ID):
//   body    { "action": "confirmar" | "descartar", "import_id": "..." }
//           { "action": "cargar_igual", "operacion_id": "..." }
//           { "action": "subir_pdf", "nombre_archivo": "...", "pdf_base64": "..." }
//           { "action": "renombrar_cuenta", "cuenta_id": "...", "titular": "..." }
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
import { confirmImport, discardImport, forceLoad, ingestPdf, renameAccount, UserError, type IncomingPdf } from './wallet.ts'

/** 'YYYY-MM-DD' corrida `dias` días. */
function sumarDias(fecha: string, dias: number): string {
  const [y, m, d] = fecha.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + dias)).toISOString().slice(0, 10)
}

const MAX_BODY_BYTES = 12 * 1024 * 1024 // a few PDFs in base64
const MAX_HTML_CHARS = 512 * 1024
const MAX_LOTE = 25
const MAX_PDF_BYTES = 5 * 1024 * 1024
const MAX_PDFS = 5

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

// The app calls the wallet actions from the browser, so responses carry CORS headers.
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
}

function respuesta(status: number, cuerpo: unknown): Response {
  return new Response(JSON.stringify(cuerpo, null, 2), {
    status,
    headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' },
  })
}

/** Decodes base64 into bytes, or null if it is not valid or too large. */
function decodePdf(b64: unknown): Uint8Array | null {
  if (typeof b64 !== 'string' || b64.length > (MAX_PDF_BYTES * 4) / 3 + 4) return null
  try {
    const bin = atob(b64.replace(/\s+/g, ''))
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    // Every PDF starts with "%PDF-".
    return bin.startsWith('%PDF-') ? bytes : null
  } catch {
    return null
  }
}

function validarAdjunto(a: unknown): IncomingPdf | string {
  if (!a || typeof a !== 'object') return 'adjunto inválido'
  const o = a as Record<string, unknown>
  if (typeof o.message_id !== 'string') return 'falta el campo "message_id"'
  if (typeof o.date_iso !== 'string' || !Number.isFinite(Date.parse(o.date_iso))) return 'date_iso inválido'
  const pdf = decodePdf(o.pdf_base64)
  if (!pdf) return 'pdf_base64 no es un PDF válido o es demasiado grande'
  return {
    origin: 'email',
    messageId: o.message_id,
    attachmentIndex: typeof o.adjunto_indice === 'number' ? o.adjunto_indice : 0,
    subject: typeof o.subject === 'string' ? o.subject : null,
    fileName: typeof o.nombre_archivo === 'string' ? o.nombre_archivo : null,
    receivedAt: new Date(o.date_iso).toISOString(),
    pdf,
  }
}

/** Household of the user behind a JWT, or null if the token is not a valid user session. */
async function householdOfUser(db: SupabaseClient, authorization: string | null): Promise<string | null> {
  const token = (authorization ?? '').replace(/^Bearer\s+/i, '').trim()
  if (!token) return null
  const { data, error } = await db.auth.getUser(token)
  if (error || !data?.user) return null
  const { data: profile } = await db.from('profiles').select('household_id').eq('id', data.user.id).maybeSingle()
  return (profile?.household_id as string | undefined) ?? null
}

/** Actions the app runs on wallet imports. */
async function walletAction(db: SupabaseClient, householdId: string, body: Record<string, unknown>): Promise<Response> {
  const id = (k: string) => (typeof body[k] === 'string' && /^[0-9a-f-]{36}$/i.test(body[k] as string) ? (body[k] as string) : null)
  try {
    switch (body.action) {
      case 'confirmar': {
        const importId = id('import_id')
        return importId ? respuesta(200, await confirmImport(db, householdId, importId)) : respuesta(400, { error: 'Falta import_id.' })
      }
      case 'descartar': {
        const importId = id('import_id')
        return importId ? respuesta(200, await discardImport(db, householdId, importId)) : respuesta(400, { error: 'Falta import_id.' })
      }
      case 'cargar_igual': {
        const opId = id('operacion_id')
        return opId ? respuesta(200, await forceLoad(db, householdId, opId)) : respuesta(400, { error: 'Falta operacion_id.' })
      }
      case 'subir_pdf': {
        const pdf = decodePdf(body.pdf_base64)
        if (!pdf) return respuesta(400, { error: 'El archivo no es un PDF válido o es demasiado grande.' })
        const nombre = typeof body.nombre_archivo === 'string' ? body.nombre_archivo : null
        const r = await ingestPdf(db, householdId, { origin: 'manual', messageId: null, attachmentIndex: null, subject: null, fileName: nombre, receivedAt: new Date().toISOString(), pdf }, false)
        return respuesta(200, r)
      }
      case 'renombrar_cuenta': {
        const accountId = id('cuenta_id')
        return accountId ? respuesta(200, await renameAccount(db, householdId, accountId, body.titular)) : respuesta(400, { error: 'Falta cuenta_id.' })
      }
      default:
        return respuesta(400, { error: 'Acción desconocida.' })
    }
  } catch (e) {
    if (e instanceof UserError) return respuesta(400, { error: e.message })
    // Only the action name is logged: never data from the PDF.
    console.error('ingest-tarjeta-email wallet action failed', String(body.action), e instanceof Error ? e.message : String(e))
    return respuesta(500, { error: 'No se pudo completar la acción.' })
  }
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
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return respuesta(405, { error: 'Usá POST.' })

  const secreto = Deno.env.get('INGEST_SECRET')
  const householdId = Deno.env.get('INGEST_HOUSEHOLD_ID')
  if (!secreto || !householdId) return respuesta(500, { error: 'Faltan los secrets INGEST_SECRET o INGEST_HOUSEHOLD_ID.' })

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  // Two ways in: the Gmail script (shared secret) or a user of the household (app actions).
  const conSecreto = req.headers.has('x-ingest-secret')
  if (conSecreto) {
    if (!secretosIguales(req.headers.get('x-ingest-secret') ?? '', secreto)) return respuesta(401, { error: 'No autorizado.' })
  } else if ((await householdOfUser(db, req.headers.get('authorization'))) !== householdId) {
    return respuesta(401, { error: 'No autorizado.' })
  }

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
  const dryRun = new URL(req.url).searchParams.get('dry_run') === '1'

  if (!conSecreto) {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return respuesta(400, { error: 'Se esperaba { "action": ... }.' })
    return walletAction(db, householdId, cuerpo as Record<string, unknown>)
  }

  // Wallet PDF attachments from the Gmail script.
  const adjuntos = (cuerpo as { adjuntos?: unknown })?.adjuntos
  if (adjuntos !== undefined) {
    if (!Array.isArray(adjuntos)) return respuesta(400, { error: 'Se esperaba { "adjuntos": [...] }.' })
    if (adjuntos.length > MAX_PDFS) return respuesta(413, { error: `Máximo ${MAX_PDFS} adjuntos por lote.` })
    const entradas: IncomingPdf[] = []
    for (const [i, a] of adjuntos.entries()) {
      const v = validarAdjunto(a)
      if (typeof v === 'string') return respuesta(400, { error: `Adjunto ${i}: ${v}.` })
      entradas.push(v)
    }
    const resultados = []
    for (const e of entradas) {
      try {
        resultados.push({ message_id: e.messageId, adjunto_indice: e.attachmentIndex, ...(await ingestPdf(db, householdId, e, dryRun)) })
      } catch (err) {
        // Same contract as the notices: the batch stops and the script retries on its next run.
        // Only ids are logged, never data from the PDF.
        console.error('ingest-tarjeta-email pdf', e.messageId, err instanceof Error ? err.message : String(err))
        return respuesta(500, { dry_run: dryRun, error: 'No se pudo procesar el adjunto.', fallo_en: e.messageId, resultados })
      }
    }
    return respuesta(200, { dry_run: dryRun, procesados: resultados.length, resultados })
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
