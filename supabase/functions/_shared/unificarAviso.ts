// ---------------------------------------------------------------------------
// Unificación de avisos de consumo en compras con tarjeta.
//
// Un mismo consumo puede llegar por dos fuentes (BBVA y Prisma) o estar ya
// cargado a mano. Los avisos NO deben duplicar gastos. Reglas:
//   - Mismo consumo = coinciden al menos 2 de 3: comercio/descripción
//     (parecidos), fecha (el día, sin la hora) y monto (en la misma moneda),
//     siempre con las fechas a 3 días o menos (así un cargo mensual,
//     ej. una suscripción, no se toma como el del mes anterior).
//   - Condición previa: la misma tarjeta (últimos 4 o alias), o la compra sin tarjeta.
//   - Apareamiento 1 a 1 y nunca entre dos avisos de la MISMA fuente: dos mails
//     de BBVA (o de Prisma) son siempre dos transacciones reales distintas.
//   - Entre varias candidatas gana la que más datos coincide; desempatan la
//     hora (±15 min), la cercanía de fecha y la de monto.
//   - Independiente del orden de llegada (BBVA no informa cuotas, Prisma sí).
//   - Las compras manuales y las editadas a mano no se modifican; las borradas
//     no se reviven.
//   - Idempotente: un mismo mail (message_id) se procesa una sola vez.
//
// Archivo PURO (sin Deno): lo usan la Edge Function y los tests.
// ---------------------------------------------------------------------------

import { comerciosCompatibles, comerciosSimilares, comercioComparable, parseAvisoTarjeta } from './parseAvisoTarjeta.ts'
import type { AvisoParseado, FuenteAviso, MailEntrante, MonedaAviso, TipoAviso } from './parseAvisoTarjeta.ts'

export type EstadoNotificacion = 'vinculada' | 'sin_tarjeta' | 'ignorada' | 'error' | 'descartada'

/** Aviso ya registrado y vinculado a una compra (lo que se necesita para aparear). */
export interface AvisoVinculado {
  fuente: FuenteAviso
  hora: string | null
  tarjeta_last4: string | null
}

/** Compra existente con fecha cercana a la del aviso (incluye borradas). */
export interface CompraCandidata {
  id: string
  fecha: string
  monto: number
  moneda: MonedaAviso
  tarjeta: string | null
  tarjeta_last4: string | null
  descripcion: string
  cuotas: number
  cuotas_confirmadas: boolean
  editado_manual: boolean
  origen: 'manual' | 'email'
  deleted: 0 | 1
  avisos: AvisoVinculado[] // avisos ya vinculados a esta compra
}

/** Fila nueva de compras_tarjeta (mismos campos que la carga manual + los de origen email). */
export interface CompraNueva {
  id: string
  household_id: string
  fecha: string
  descripcion: string
  monto: number
  moneda: MonedaAviso
  tarjeta: string | null
  cuotas: number
  tasa: number
  created_by: null
  created_by_nombre: string
  updated_at: string
  deleted: 0
  origen: 'email'
  cuotas_confirmadas: boolean
  editado_manual: false
  tarjeta_last4: string | null
  posible_duplicado: boolean
}

export type CambiosCompra = Partial<Pick<CompraNueva, 'cuotas' | 'cuotas_confirmadas' | 'descripcion' | 'tarjeta' | 'updated_at'>>

/** Fila nueva de notificaciones_tarjeta. */
export interface NotificacionNueva {
  id: string
  household_id: string
  gmail_message_id: string
  fuente: FuenteAviso
  recibido_at: string
  tipo_aviso: TipoAviso
  tarjeta_last4: string | null
  marca: string | null
  titular: string | null
  comercio_raw: string | null
  fecha: string | null
  hora: string | null
  moneda: MonedaAviso | null
  monto: number | null
  cuotas: number | null
  estado: EstadoNotificacion
  error: string | null
  compra_id: string | null
  texto_plano: string
}

/** Acceso a datos que necesita el proceso (Supabase en producción, memoria en los tests). */
export interface StoreAvisos {
  existeNotificacion(messageId: string): Promise<boolean>
  aliasDe(last4: string): Promise<string | null>
  /** Compras (incluidas las borradas) con fecha entre `fecha` ± DIAS_VENTANA días. */
  comprasCandidatas(fecha: string): Promise<CompraCandidata[]>
  insertarNotificacion(n: NotificacionNueva): Promise<void>
  borrarNotificacion(messageId: string): Promise<void>
  insertarCompra(c: CompraNueva): Promise<void>
  actualizarCompra(id: string, cambios: CambiosCompra): Promise<void>
}

export interface MensajeEntrante extends MailEntrante {
  message_id: string
}

export interface Contexto {
  householdId: string
  ahoraIso: string
  nuevoId: () => string
}

export type Accion =
  | { tipo: 'ya_procesado' }
  | { tipo: 'remitente_no_permitido' }
  | { tipo: 'registrado_sin_compra'; estado: 'ignorada' | 'error'; motivo: string | null }
  | { tipo: 'crear_compra'; compra: CompraNueva }
  | { tipo: 'vincular'; compra_id: string; cambios: CambiosCompra | null; motivo: string }
  | { tipo: 'ignorar_borrada'; compra_id: string }

export interface Resultado {
  message_id: string
  accion: Accion
  notificacion: NotificacionNueva | null
}

export const NOMBRE_ORIGEN_EMAIL = 'Aviso por mail'
/** Distancia máxima entre fechas para que dos registros puedan ser el mismo consumo. */
export const DIAS_VENTANA = 3
const MINUTOS_DESEMPATE = 15
/** Diferencia de monto que se considera "el mismo monto" (redondeos al cargar a mano). */
const TOLERANCIA_MONTO: Record<MonedaAviso, number> = { ARS: 1, USD: 0.01 }

// ---------- Decisión (pura) ----------

function minutos(hora: string | null): number | null {
  if (!hora) return null
  const [h, m] = hora.split(':').map(Number)
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null
}

function difMinutos(a: string | null, b: string | null): number | null {
  const x = minutos(a)
  const y = minutos(b)
  return x === null || y === null ? null : Math.abs(x - y)
}

/** Días entre dos fechas 'YYYY-MM-DD' (valor absoluto). */
export function diasEntreFechas(a: string, b: string): number {
  const [ya, ma, da] = a.split('-').map(Number)
  const [yb, mb, db] = b.split('-').map(Number)
  return Math.abs(Math.round((Date.UTC(ya, ma - 1, da) - Date.UTC(yb, mb - 1, db)) / 86_400_000))
}

export interface CondicionesCoincidencia {
  comercio: boolean
  fecha: boolean
  monto: boolean
}

interface Evaluacion {
  compra: CompraCandidata
  cond: CondicionesCoincidencia
  n: number
  difDias: number
  difMonto: number
  difHora: number | null
}

/**
 * ¿La compra puede ser este consumo, más allá de los datos? Tiene que ser de la
 * misma tarjeta (o no tener tarjeta) y no tener ya un aviso de esta misma fuente.
 */
function elegible(aviso: AvisoParseado, c: CompraCandidata, tarjetaAlias: string | null): boolean {
  // Una compra borrada solo importa si ya estaba vinculada a avisos (para no revivirla).
  if (c.deleted === 1 && c.avisos.length === 0) return false
  // 1 a 1 y nunca dos avisos de la misma fuente en la misma compra.
  if (c.avisos.some((a) => a.fuente === aviso.fuente)) return false
  // Tarjeta: por los últimos 4 si la compra los conoce; si no, por la tarjeta cargada.
  const last4 = new Set([c.tarjeta_last4, ...c.avisos.map((a) => a.tarjeta_last4)].filter((x): x is string => !!x))
  if (last4.size > 0) return aviso.tarjeta_last4 !== null && last4.has(aviso.tarjeta_last4)
  if (!c.tarjeta) return true
  return tarjetaAlias !== null && c.tarjeta === tarjetaAlias
}

/** Compara aviso y compra: comercio, fecha y monto. null si no llegan a 2 de 3 o las fechas están lejos. */
export function evaluarCoincidencia(aviso: AvisoParseado, c: CompraCandidata): Evaluacion | null {
  const difDias = diasEntreFechas(aviso.fecha!, c.fecha)
  if (difDias > DIAS_VENTANA) return null
  const mismaMoneda = c.moneda === aviso.moneda
  const difMonto = mismaMoneda ? Math.abs(c.monto - aviso.monto!) : Number.MAX_SAFE_INTEGER
  const cond: CondicionesCoincidencia = {
    comercio: comerciosSimilares(aviso.comercio, c.descripcion),
    fecha: difDias === 0,
    monto: mismaMoneda && difMonto <= TOLERANCIA_MONTO[aviso.moneda!] + 1e-9,
  }
  const n = (cond.comercio ? 1 : 0) + (cond.fecha ? 1 : 0) + (cond.monto ? 1 : 0)
  if (n < 2) return null
  const otro = c.avisos.find((a) => a.fuente !== aviso.fuente)
  return { compra: c, cond, n, difDias, difMonto, difHora: difMinutos(aviso.hora, otro?.hora ?? null) }
}

/** La compra existente que es este mismo consumo, o null si no hay ninguna. */
function elegirCoincidencia(aviso: AvisoParseado, candidatas: CompraCandidata[], tarjetaAlias: string | null): Evaluacion | null {
  const posibles = candidatas
    .filter((c) => elegible(aviso, c, tarjetaAlias))
    .map((c) => evaluarCoincidencia(aviso, c))
    .filter((e): e is Evaluacion => e !== null)
  if (posibles.length === 0) return null
  const enVentana = (e: Evaluacion) => (e.difHora !== null && e.difHora <= MINUTOS_DESEMPATE ? 1 : 0)
  return posibles.sort(
    (a, b) =>
      b.n - a.n || // más datos coincidentes
      a.compra.deleted - b.compra.deleted || // a igualdad, una activa antes que una borrada
      enVentana(b) - enVentana(a) || // hora del otro aviso a ±15 min
      a.difDias - b.difDias ||
      a.difMonto - b.difMonto ||
      (a.difHora ?? Number.MAX_SAFE_INTEGER) - (b.difHora ?? Number.MAX_SAFE_INTEGER) ||
      a.compra.id.localeCompare(b.compra.id)
  )[0]
}

// Subscription and digital services charged by automatic debit: always a single payment.
// BBVA notices do not say whether a charge is an automatic debit, nor its installments, so
// these merchants are recognized by name (compared in comercioComparable form: uppercase
// letters and digits only, e.g. "GOOGLE *YouTubePre" -> "GOOGLEYOUTUBEPRE").
export const SUBSCRIPTION_MERCHANTS = [
  'SPOTIFY',
  'YOUTUBE',
  'GOOGLE',
  'NETFLIX',
  'DISNEY',
  'HBO',
  'PRIMEVIDEO',
  'AMAZONPRIME',
  'PARAMOUNT',
  'CRUNCHYROLL',
  'DEEZER',
  'APPLECOM',
  'ITUNES',
  'ICLOUD',
  'MICROSOFT',
  'XBOX',
  'PLAYSTATION',
  'ANTHROPIC',
  'OPENAI',
  'CHATGPT',
  'DROPBOX',
  'ADOBE',
  'CANVA',
]

/** True if the merchant is a subscription / digital service from SUBSCRIPTION_MERCHANTS. */
export function esComercioSuscripcion(comercio: string | null | undefined): boolean {
  const c = comercioComparable(comercio)
  return c !== '' && SUBSCRIPTION_MERCHANTS.some((m) => c.includes(m))
}

/** Cuotas que corresponden según el aviso (las compras en dólares van siempre en 1 pago, como en la carga manual). */
function cuotasDelAviso(aviso: AvisoParseado): { cuotas: number; confirmadas: boolean } {
  if (aviso.moneda === 'USD') return { cuotas: 1, confirmadas: true }
  // A subscription is always one payment, even if the notice does not say (BBVA).
  if (aviso.cuotas === null && esComercioSuscripcion(aviso.comercio)) return { cuotas: 1, confirmadas: true }
  if (aviso.cuotas === null) return { cuotas: 1, confirmadas: false }
  return { cuotas: Math.max(1, aviso.cuotas), confirmadas: true }
}

/** Qué cambiar en la compra gemela al llegar el aviso de la otra fuente (null si nada). */
function cambiosParaGemela(aviso: AvisoParseado, c: CompraCandidata, tarjetaAlias: string | null, ahoraIso: string): CambiosCompra | null {
  const cambios: CambiosCompra = {}
  const { cuotas, confirmadas } = cuotasDelAviso(aviso)
  if (!c.cuotas_confirmadas && confirmadas) {
    cambios.cuotas = cuotas
    cambios.cuotas_confirmadas = true
  }
  // Se completa el comercio con el nombre más largo (BBVA lo trunca).
  if (aviso.comercio && comerciosCompatibles(aviso.comercio, c.descripcion) &&
      comercioComparable(aviso.comercio).length > comercioComparable(c.descripcion).length) {
    cambios.descripcion = aviso.comercio
  }
  if (!c.tarjeta && tarjetaAlias) cambios.tarjeta = tarjetaAlias
  if (Object.keys(cambios).length === 0) return null
  cambios.updated_at = ahoraIso
  return cambios
}

/** Decide qué hacer con un aviso ya parseado y válido (resultado 'ok'). */
export function decidir(
  aviso: AvisoParseado,
  tarjetaAlias: string | null,
  candidatas: CompraCandidata[],
  ctx: Contexto
): Accion {
  const coincidencia = elegirCoincidencia(aviso, candidatas, tarjetaAlias)
  if (coincidencia) {
    const c = coincidencia.compra
    const datos = [coincidencia.cond.comercio && 'comercio', coincidencia.cond.fecha && 'fecha', coincidencia.cond.monto && 'monto']
      .filter(Boolean)
      .join(', ')
    if (c.deleted === 1) return { tipo: 'ignorar_borrada', compra_id: c.id }
    if (c.editado_manual) {
      return { tipo: 'vincular', compra_id: c.id, cambios: null, motivo: `Mismo consumo (coinciden ${datos}). La compra fue editada a mano: no se modifica.` }
    }
    if (c.origen === 'manual') {
      return { tipo: 'vincular', compra_id: c.id, cambios: null, motivo: `Compra cargada a mano (coinciden ${datos}): no se modifica.` }
    }
    return {
      tipo: 'vincular',
      compra_id: c.id,
      cambios: cambiosParaGemela(aviso, c, tarjetaAlias, ctx.ahoraIso),
      motivo: `Mismo consumo informado por la otra fuente (coinciden ${datos}).`,
    }
  }

  const { cuotas, confirmadas } = cuotasDelAviso(aviso)
  return {
    tipo: 'crear_compra',
    compra: {
      id: ctx.nuevoId(),
      household_id: ctx.householdId,
      fecha: aviso.fecha!,
      descripcion: aviso.comercio ?? '',
      monto: aviso.monto!,
      moneda: aviso.moneda!,
      tarjeta: tarjetaAlias,
      cuotas,
      tasa: 0,
      created_by: null,
      created_by_nombre: NOMBRE_ORIGEN_EMAIL,
      updated_at: ctx.ahoraIso,
      deleted: 0,
      origen: 'email',
      cuotas_confirmadas: confirmadas,
      editado_manual: false,
      tarjeta_last4: aviso.tarjeta_last4,
      // Ya no se crean compras "por las dudas": si había una candidata, el aviso se vinculó a ella.
      posible_duplicado: false,
    },
  }
}

// ---------- Proceso completo de un mail ----------

function notificacionDe(msg: MensajeEntrante, aviso: AvisoParseado, ctx: Contexto): NotificacionNueva {
  return {
    id: ctx.nuevoId(),
    household_id: ctx.householdId,
    gmail_message_id: msg.message_id,
    fuente: aviso.fuente,
    recibido_at: msg.date_iso,
    tipo_aviso: aviso.tipo_aviso,
    tarjeta_last4: aviso.tarjeta_last4,
    marca: aviso.marca,
    titular: aviso.titular,
    comercio_raw: aviso.comercio_raw,
    fecha: aviso.fecha,
    hora: aviso.hora,
    moneda: aviso.moneda,
    monto: aviso.monto,
    cuotas: aviso.cuotas,
    estado: 'error',
    error: aviso.motivo,
    compra_id: null,
    texto_plano: aviso.texto_plano,
  }
}

/**
 * Procesa un mail: lo registra en notificaciones_tarjeta y crea o vincula la
 * compra. Con `simular` no escribe nada (dry run). Si falla la escritura de la
 * compra, borra la notificación para que el mail se reintente en la próxima corrida.
 */
export async function procesarMensaje(
  store: StoreAvisos,
  msg: MensajeEntrante,
  ctx: Contexto,
  simular = false
): Promise<Resultado> {
  if (await store.existeNotificacion(msg.message_id)) {
    return { message_id: msg.message_id, accion: { tipo: 'ya_procesado' }, notificacion: null }
  }
  const aviso = parseAvisoTarjeta(msg)
  if (!aviso) return { message_id: msg.message_id, accion: { tipo: 'remitente_no_permitido' }, notificacion: null }

  const notif = notificacionDe(msg, aviso, ctx)

  if (aviso.resultado !== 'ok') {
    notif.estado = aviso.resultado
    const accion: Accion = { tipo: 'registrado_sin_compra', estado: aviso.resultado, motivo: aviso.motivo }
    if (!simular) await store.insertarNotificacion(notif)
    return { message_id: msg.message_id, accion, notificacion: notif }
  }

  const alias = aviso.tarjeta_last4 ? await store.aliasDe(aviso.tarjeta_last4) : null
  const candidatas = await store.comprasCandidatas(aviso.fecha!)
  const accion = decidir(aviso, alias, candidatas, ctx)

  if (accion.tipo === 'ignorar_borrada') {
    notif.estado = 'ignorada'
    notif.error = 'El consumo corresponde a una compra que fue borrada: no se vuelve a crear.'
    notif.compra_id = accion.compra_id
  } else if (accion.tipo === 'crear_compra') {
    notif.estado = accion.compra.tarjeta ? 'vinculada' : 'sin_tarjeta'
    notif.error = null
    notif.compra_id = accion.compra.id
  } else if (accion.tipo === 'vincular') {
    notif.estado = alias || candidatas.find((c) => c.id === accion.compra_id)?.tarjeta ? 'vinculada' : 'sin_tarjeta'
    notif.error = null
    notif.compra_id = accion.compra_id
  }

  if (simular) return { message_id: msg.message_id, accion, notificacion: notif }

  // Primero se "reserva" el mail (UNIQUE household + message_id) y después se toca la compra.
  await store.insertarNotificacion(notif)
  try {
    if (accion.tipo === 'crear_compra') await store.insertarCompra(accion.compra)
    else if (accion.tipo === 'vincular' && accion.cambios) await store.actualizarCompra(accion.compra_id, accion.cambios)
  } catch (e) {
    await store.borrarNotificacion(msg.message_id)
    throw e
  }
  return { message_id: msg.message_id, accion, notificacion: notif }
}

// ---------- Store en memoria (tests y simulación de dry run) ----------

export interface CompraEnMemoria extends Omit<CompraNueva, 'origen' | 'created_by' | 'editado_manual' | 'deleted' | 'posible_duplicado'> {
  origen: 'manual' | 'email'
  created_by: string | null
  editado_manual: boolean
  deleted: 0 | 1
  posible_duplicado: boolean
}

export class StoreEnMemoria implements StoreAvisos {
  compras: CompraEnMemoria[] = []
  notificaciones: NotificacionNueva[] = []
  alias = new Map<string, string>()

  async existeNotificacion(messageId: string) {
    return this.notificaciones.some((n) => n.gmail_message_id === messageId)
  }
  async aliasDe(last4: string) {
    return this.alias.get(last4) ?? null
  }
  async comprasCandidatas(fecha: string): Promise<CompraCandidata[]> {
    return this.compras
      .filter((c) => diasEntreFechas(c.fecha, fecha) <= DIAS_VENTANA)
      .map((c) => ({
        id: c.id,
        fecha: c.fecha,
        monto: c.monto,
        moneda: c.moneda,
        tarjeta: c.tarjeta,
        tarjeta_last4: c.tarjeta_last4,
        descripcion: c.descripcion,
        cuotas: c.cuotas,
        cuotas_confirmadas: c.cuotas_confirmadas,
        editado_manual: c.editado_manual,
        origen: c.origen,
        deleted: c.deleted,
        avisos: this.notificaciones
          .filter((n) => n.compra_id === c.id)
          .map((n) => ({ fuente: n.fuente, hora: n.hora, tarjeta_last4: n.tarjeta_last4 })),
      }))
  }
  async insertarNotificacion(n: NotificacionNueva) {
    if (this.notificaciones.some((x) => x.gmail_message_id === n.gmail_message_id)) throw new Error('duplicate key')
    this.notificaciones.push({ ...n })
  }
  async borrarNotificacion(messageId: string) {
    this.notificaciones = this.notificaciones.filter((n) => n.gmail_message_id !== messageId)
  }
  async insertarCompra(c: CompraNueva) {
    this.compras.push({ ...c })
  }
  async actualizarCompra(id: string, cambios: CambiosCompra) {
    const c = this.compras.find((x) => x.id === id)
    if (c) Object.assign(c, cambios)
  }
}
