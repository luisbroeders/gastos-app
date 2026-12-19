// ---------------------------------------------------------------------------
// Parser de los mails de aviso de consumo con tarjeta de crédito.
//
// Archivo PURO: sin APIs de Deno ni del navegador, para poder usarlo desde la
// Edge Function y testearlo con Vitest. No depende de la estructura del HTML
// (el de Prisma viene mal formado): lo pasa a texto plano y aplica regex.
//
// Formatos soportados:
//   - BBVA (avisos-bbva-ar@bbva.com, "Compra aprobada")
//   - Prisma/Payway (alertas@infomistarjetas.com, "Novedades de tus transacciones")
//   - BNA Mastercard via MisConsultas/Fiserv (alertas@misconsultas.com.ar, "Aviso de consumo con tarjeta")
// ---------------------------------------------------------------------------

export type FuenteAviso = 'bbva' | 'prisma' | 'bna'
export type TipoAviso = 'consumo' | 'debito_automatico' | 'otro'
export type MonedaAviso = 'ARS' | 'USD'

export interface AvisoParseado {
  fuente: FuenteAviso
  tipo_aviso: TipoAviso
  /** ok = es un consumo autorizado con tarjeta de crédito y se leyó completo. */
  resultado: 'ok' | 'ignorada' | 'error'
  motivo: string | null
  tarjeta_last4: string | null
  marca: string | null // solo BBVA lo informa en el texto
  titular: string | null
  comercio_raw: string | null // tal cual vino (con espacios de relleno, etc.)
  comercio: string | null // trim + espacios colapsados
  fecha: string | null // YYYY-MM-DD, del cuerpo del mail (hora local)
  hora: string | null // HH:MM local: del cuerpo (Prisma) o del header Date en UTC-3 (BBVA)
  moneda: MonedaAviso | null
  monto: number | null
  cuotas: number | null // null = el aviso no informa cuotas (BBVA)
  texto_plano: string
}

export interface MailEntrante {
  from: string
  subject: string
  html: string
  date_iso: string // header Date del mail, en ISO
}

export const REMITENTES: Record<string, FuenteAviso> = {
  'avisos-bbva-ar@bbva.com': 'bbva',
  'alertas@infomistarjetas.com': 'prisma',
  'alertas@misconsultas.com.ar': 'bna',
}

/** Fuente según el remitente ("Nombre <mail>" o "mail"); null si no es uno de los conocidos. */
export function fuenteDeRemitente(from: string): FuenteAviso | null {
  const m = from.match(/<([^>]+)>/)
  const mail = (m ? m[1] : from).trim().toLowerCase()
  return REMITENTES[mail] ?? null
}

// ---------- Utilidades ----------

const ENTIDADES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  ntilde: 'ñ', Ntilde: 'Ñ', nacute: '\u0144', uuml: 'ü', Uuml: 'Ü',
  iquest: '¿', iexcl: '¡', ordm: 'º', ordf: '\u00aa', deg: '°', ndash: '–', mdash: '—',
}

function decodificarEntidades(t: string): string {
  return t.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (todo, e: string) => {
    if (e[0] === '#') {
      const cod = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(cod) ? String.fromCodePoint(cod) : todo
    }
    return ENTIDADES[e] ?? todo
  })
}

/** HTML -> texto plano con espacios normalizados (no depende de que el HTML esté bien formado). */
export function htmlATexto(html: string): string {
  const sinBloques = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, ' ')
  return decodificarEntidades(sinBloques.replace(/<[^>]*>/g, ' '))
    .replace(/[\u00a0\u200b\u200c\u200d\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Formato argentino: punto = miles, coma = decimal ("59.000,00" -> 59000; "3,19" -> 3.19). */
export function parseMontoArgentino(texto: string): number | null {
  const limpio = texto.trim()
  if (!limpio) return null
  const num = parseFloat(limpio.replace(/\./g, '').replace(',', '.'))
  return Number.isFinite(num) ? num : null
}

export function normalizarEspacios(t: string): string {
  return t.replace(/\s+/g, ' ').trim()
}

function monedaDeSimbolo(simbolo: string): MonedaAviso | null {
  const s = simbolo.toUpperCase().replace(/\s/g, '')
  if (s === '$' || s === 'ARS') return 'ARS'
  if (s === 'U$S' || s === 'US$' || s === 'USD' || s === 'U$D') return 'USD'
  return null
}

/** 'dd/mm/yyyy' -> 'yyyy-mm-dd' (null si la fecha no existe). */
function fechaISO(d: string, m: string, y: string): string | null {
  const dia = parseInt(d, 10)
  const mes = parseInt(m, 10)
  const anio = parseInt(y, 10)
  const f = new Date(Date.UTC(anio, mes - 1, dia))
  if (f.getUTCFullYear() !== anio || f.getUTCMonth() !== mes - 1 || f.getUTCDate() !== dia) return null
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`
}

/** Hora local de Argentina (UTC-3, sin horario de verano) a partir de un instante ISO. */
export function horaArgentina(iso: string): string | null {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  const local = new Date(t - 3 * 60 * 60 * 1000)
  return `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`
}

// Palabras que indican que el aviso NO es un consumo aprobado (no se adivina nada: se registra para revisar).
const RE_NO_APROBADO = /rechaz|anula|devoluci|revers|cancelad|contracargo|denegad|no autorizad|no aprobad/i

function base(fuente: FuenteAviso, texto: string): AvisoParseado {
  return {
    fuente,
    tipo_aviso: 'otro',
    resultado: 'error',
    motivo: null,
    tarjeta_last4: null,
    marca: null,
    titular: null,
    comercio_raw: null,
    comercio: null,
    fecha: null,
    hora: null,
    moneda: null,
    monto: null,
    cuotas: null,
    texto_plano: texto,
  }
}

// ---------- BBVA ----------

// Dos variantes reales:
//   adicional: "...un pago con la tarjeta de crédito Visa terminada en 7942, a nombre de TITULAR. dd/mm/yyyy ..."
//   titular:   "...un pago con tu tarjeta de crédito Visa terminada en 7959. dd/mm/yyyy ..." (sin "a nombre de")
//   (sometimes with a space before the period: "terminada en 7959 . dd/mm/yyyy")
const RE_BBVA =
  /se realiz[oó] un pago con (?:la|tu) tarjeta de (cr[eé]dito|d[eé]bito) ([A-Za-z][A-Za-z ]*?) terminada en (\d{4})\s*(?:, a nombre de (.+?))?\s*\.?\s+(\d{2})\/(\d{2})\/(\d{4})\s+(.+?)\s+(ARS|USD|U\$S|US\$)\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})/i

function parsearBBVA(mail: MailEntrante, texto: string): AvisoParseado {
  const r = base('bbva', texto)
  r.hora = horaArgentina(mail.date_iso)
  const m = texto.match(RE_BBVA)
  if (!m) {
    if (RE_NO_APROBADO.test(texto) || RE_NO_APROBADO.test(mail.subject)) {
      r.resultado = 'ignorada'
      r.motivo = 'El aviso no es de un pago aprobado (rechazo, anulación o devolución).'
    } else {
      r.motivo = 'Plantilla de BBVA desconocida: no se encontró el detalle del pago.'
    }
    return r
  }
  const [, tipoTarjeta, marca, last4, titular, d, mes, y, comercio, simbolo, importe] = m
  r.tipo_aviso = 'consumo'
  r.tarjeta_last4 = last4
  r.marca = normalizarEspacios(marca)
  r.titular = titular ? normalizarEspacios(titular) : null // la variante del titular no lo nombra
  r.comercio_raw = comercio
  r.comercio = normalizarEspacios(comercio)
  r.fecha = fechaISO(d, mes, y)
  r.moneda = monedaDeSimbolo(simbolo)
  r.monto = parseMontoArgentino(importe)
  r.cuotas = null // BBVA no informa cuotas

  if (/^d/i.test(tipoTarjeta)) {
    r.resultado = 'ignorada'
    r.motivo = 'Pago con tarjeta de débito: por ahora solo se cargan tarjetas de crédito.'
  } else if (!/compra aprobada/i.test(mail.subject) && RE_NO_APROBADO.test(mail.subject)) {
    r.resultado = 'ignorada'
    r.motivo = `Asunto no esperado: "${mail.subject}".`
  } else if (!r.fecha || r.monto === null || !r.moneda) {
    r.motivo = 'No se pudo interpretar la fecha o el importe.'
  } else {
    r.resultado = 'ok'
  }
  return r
}

// ---------- Prisma / Payway ----------

const RE_PRISMA =
  /autorizaci[oó]n (?:de consumo|del d[eé]bito autom[aá]tico) de (\$|U\$S|US\$|USD)\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})(?:\s+en\s+(\d{1,2})\s+cuotas?)?\s+en el establecimiento\s+(.+?)\s*,\s*el d[ií]a\s+(\d{2})\/(\d{2})\/(\d{4})\s+a las\s+(\d{1,2}):(\d{2})\s*hs\.?\s+con la tarjeta de\s+(.+?)\s+finalizada en\s+(\d{4})/i

function parsearPrisma(mail: MailEntrante, texto: string, html: string): AvisoParseado {
  const r = base('prisma', texto)
  const aviso = texto.match(/Aviso de ([^.]*?)(?: -->|\s+Queremos|\s+Hola|$)/i)?.[1] ?? ''
  if (/^consumo autorizado/i.test(aviso)) r.tipo_aviso = 'consumo'
  else if (/^d[eé]bito autom[aá]tico autorizado/i.test(aviso)) r.tipo_aviso = 'debito_automatico'

  if (r.tipo_aviso === 'otro') {
    r.resultado = RE_NO_APROBADO.test(aviso) || RE_NO_APROBADO.test(texto) ? 'ignorada' : 'error'
    r.motivo = aviso
      ? `Aviso no soportado: "Aviso de ${normalizarEspacios(aviso)}".`
      : 'Plantilla de Prisma desconocida: no se encontró el tipo de aviso.'
    return r
  }

  // El comercio se toma del HTML sin colapsar espacios para conservar el relleno original en comercio_raw.
  const m = texto.match(RE_PRISMA)
  if (!m) {
    r.motivo = 'Plantilla de Prisma desconocida: no se encontró el detalle de la autorización.'
    return r
  }
  const [, simbolo, importe, cuotas, comercio, d, mes, y, hh, mm, titular, last4] = m
  const crudo = comercioCrudoPrisma(html) ?? comercio
  r.tarjeta_last4 = last4
  r.titular = normalizarEspacios(titular)
  r.comercio_raw = crudo
  r.comercio = normalizarEspacios(comercio)
  r.fecha = fechaISO(d, mes, y)
  r.hora = `${hh.padStart(2, '0')}:${mm}`
  r.moneda = monedaDeSimbolo(simbolo)
  r.monto = parseMontoArgentino(importe)
  r.cuotas = cuotas ? parseInt(cuotas, 10) : 1 // Prisma solo escribe "en N cuotas" si N > 1

  if (!r.fecha || r.monto === null || !r.moneda) {
    r.motivo = 'No se pudo interpretar la fecha o el importe.'
  } else {
    r.resultado = 'ok'
  }
  return r
}

/** Comercio tal cual figura en el HTML de Prisma (con sus espacios de relleno), si se puede ubicar. */
function comercioCrudoPrisma(html: string): string | null {
  const plano = decodificarEntidades(html.replace(/<[^>]*>/g, ''))
  const m = plano.match(/en el establecimiento\s+([\s\S]*?),\s*el d[ií]a/i)
  return m ? m[1].replace(/^\s+/, '') : null
}

// ---------- BNA Mastercard (MisConsultas / Fiserv) ----------

// The notice is a list of "Label: value" items. Each field is read by its label, up to
// the next known label, so the order of the items does not matter.
const BNA_LABELS = [
  'Tipo de Movimiento',
  'Comercio',
  'Importe',
  'Moneda',
  'Fecha',
  'Hora',
  'Cantidad cuotas',
  'Estado',
  '[UÚ]ltimos 4 d[ií]gitos de la tarjeta',
  'Ubicaci[oó]n',
]
const BNA_END = `(?=\\s+(?:${BNA_LABELS.join('|')}):|\\s+Si desea obtener|$)`

function bnaField(text: string, label: string): string | null {
  const m = new RegExp(`(?:^|\\s)${label}:\\s*(.*?)\\s*${BNA_END}`, 'i').exec(text)
  return m && m[1] ? m[1] : null
}

function bnaCurrency(value: string | null): MonedaAviso | null {
  const v = (value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim()
  if (v === 'PESOS' || v === 'ARS' || v === '$') return 'ARS'
  if (v.startsWith('DOLAR') || v === 'USD' || v === 'U$S' || v === 'US$') return 'USD'
  return null
}

function parseBna(text: string, html: string): AvisoParseado {
  const r = base('bna', text)
  const kind = bnaField(text, 'Tipo de Movimiento')
  const state = bnaField(text, 'Estado')
  const amount = bnaField(text, 'Importe')
  const date = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(bnaField(text, 'Fecha') ?? '')
  const time = /^(\d{1,2}):(\d{2})/.exec(bnaField(text, 'Hora') ?? '')
  const installments = bnaField(text, 'Cantidad cuotas')
  const last4 = /^\d{4}$/.exec(bnaField(text, '[UÚ]ltimos 4 d[ií]gitos de la tarjeta') ?? '')
  const merchant = bnaField(text, 'Comercio')

  if (!kind) {
    r.motivo = 'Plantilla de BNA desconocida: no se encontró el tipo de movimiento.'
    return r
  }
  r.tarjeta_last4 = last4 ? last4[0] : null
  r.marca = /Tarjeta\s+([A-Za-z]+)\s+emitida por/i.exec(text)?.[1] ?? null
  r.titular = /^(.+?)\s+A trav[eé]s de nuestro sistema de alertas/i.exec(text)?.[1]?.trim() ?? null
  r.comercio = merchant ? normalizarEspacios(merchant) : null
  // Raw merchant from the HTML, keeping its padding spaces.
  const rawMerchant = /Comercio:\s*<b>([\s\S]*?)<\/b>/i.exec(html)?.[1]
  r.comercio_raw = rawMerchant !== undefined ? decodificarEntidades(rawMerchant) : merchant
  r.fecha = date ? fechaISO(date[1], date[2], date[3]) : null
  r.hora = time ? `${time[1].padStart(2, '0')}:${time[2]}` : null
  r.moneda = bnaCurrency(bnaField(text, 'Moneda'))
  r.monto = amount ? parseMontoArgentino(amount) : null
  r.cuotas = installments && /^\d+$/.test(installments) ? Math.max(1, parseInt(installments, 10)) : null

  if (!/^compra$/i.test(kind)) {
    r.resultado = RE_NO_APROBADO.test(kind) ? 'ignorada' : 'error'
    r.motivo = `Tipo de movimiento no soportado: "${kind}".`
    return r
  }
  r.tipo_aviso = 'consumo'
  if (!/^aprobad[ao]$/i.test(state ?? '')) {
    r.resultado = 'ignorada'
    r.motivo = `El movimiento no está aprobado (estado: "${state ?? 'desconocido'}").`
  } else if (!r.fecha || r.monto === null || !r.moneda || !r.tarjeta_last4) {
    r.motivo = 'No se pudo interpretar la fecha, el importe, la moneda o la tarjeta.'
  } else {
    r.resultado = 'ok'
  }
  return r
}

// ---------- Entrada principal ----------

/** Days between two 'YYYY-MM-DD' dates (absolute value). */
function daysApart(a: string, b: string): number {
  return Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86_400_000
}

/** Max distance between the purchase date and the mail date before the year is considered wrong. */
const MAX_DAYS_FROM_MAIL = 7

/**
 * Fixes a wrong year in the notice body (BNA sent "18/12/2025" in a mail received on
 * 18/12/2026). If the body date is far from the mail date but the same day and month in a
 * year next to the mail's lands close to it, that year is used. Otherwise it is left as is.
 */
export function fixNoticeYear(date: string, mailIso: string): string {
  const t = Date.parse(mailIso)
  if (!Number.isFinite(t)) return date
  const mailDay = new Date(t - 3 * 60 * 60 * 1000).toISOString().slice(0, 10) // Argentina, UTC-3
  if (daysApart(date, mailDay) <= MAX_DAYS_FROM_MAIL) return date
  const mailYear = Number(mailDay.slice(0, 4))
  for (const year of [mailYear, mailYear - 1, mailYear + 1]) {
    const candidate = `${year}${date.slice(4)}`
    if (!Number.isNaN(Date.parse(candidate + 'T00:00:00Z')) && daysApart(candidate, mailDay) <= MAX_DAYS_FROM_MAIL) return candidate
  }
  return date
}

/**
 * Lee un mail de aviso. Devuelve null si el remitente no es uno de los
 * soportados (la Edge Function lo rechaza sin guardarlo).
 */
export function parseAvisoTarjeta(mail: MailEntrante): AvisoParseado | null {
  const fuente = fuenteDeRemitente(mail.from)
  if (!fuente) return null
  const texto = htmlATexto(mail.html)
  const aviso =
    fuente === 'bbva' ? parsearBBVA(mail, texto) : fuente === 'bna' ? parseBna(texto, mail.html) : parsearPrisma(mail, texto, mail.html)
  if (aviso.fecha) aviso.fecha = fixNoticeYear(aviso.fecha, mail.date_iso)
  // A zero amount is not a purchase (card check, toll pre-authorization): keep the
  // notice for the record, but never create a purchase from it.
  if (aviso.resultado === 'ok' && aviso.monto === 0) {
    aviso.resultado = 'ignorada'
    aviso.motivo = 'Aviso con importe 0 (validación de la tarjeta o preautorización): no es una compra.'
  }
  return aviso
}

/** Comercio normalizado para comparar: mayúsculas y solo letras/números ("MERPAGO*MERCADOLIB" -> "MERPAGOMERCADOLIB"). */
export function comercioComparable(t: string | null | undefined): string {
  return (t ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

/** ¿Los comercios son "el mismo"? Iguales o uno prefijo del otro (BBVA trunca a ~18 caracteres). */
export function comerciosCompatibles(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = comercioComparable(a)
  const y = comercioComparable(b)
  if (!x || !y) return false
  return x.startsWith(y) || y.startsWith(x)
}

// Prefijos de procesadores de pago y palabras de relleno: no identifican al comercio
// ("MERPAGO*CARREFOUR" y "MERPAGO*SHELL" no son el mismo por compartir "MERPAGO").
const PALABRAS_NO_COMERCIO = new Set([
  'MERPAGO', 'MERCADOPAGO', 'DLO', 'MODOQRI', 'MODO', 'PAYU', 'OPENPAY', 'PAYWAY', 'PAGO', 'PAGOS',
  'COMPRA', 'CUOTA', 'CUOTAS', 'COM', 'WWW', 'NET', 'SRL', 'SAS', 'THE', 'DEL', 'LOS', 'LAS', 'USD', 'ARS',
])

function palabrasComercio(t: string | null | undefined): string[] {
  return (t ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((p) => p.length >= 3 && !/^\d+$/.test(p) && !PALABRAS_NO_COMERCIO.has(p))
}

/**
 * ¿Comercio del aviso y descripción de la compra se parecen? Sirve también para
 * descripciones escritas a mano: uno prefijo del otro, o comparten una palabra
 * significativa (una contenida en la otra: "Mercado Libre" ~ "MERPAGO*MERCADOLIB").
 */
export function comerciosSimilares(a: string | null | undefined, b: string | null | undefined): boolean {
  if (comerciosCompatibles(a, b)) return true
  const pa = palabrasComercio(a)
  const pb = palabrasComercio(b)
  for (const x of pa) {
    for (const y of pb) {
      if (x === y) return true
      if (x.length >= 4 && y.includes(x)) return true
      if (y.length >= 4 && x.includes(y)) return true
    }
  }
  return false
}
