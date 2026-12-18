export type TipoMovimiento = 'gasto' | 'ingreso'

export interface Movimiento {
  id: string // uuid, generado en el cliente (crypto.randomUUID)
  household_id: string
  fecha: string // YYYY-MM-DD
  categoria: string
  detalle: string
  monto: number // siempre positivo, el signo lo da `tipo`
  tipo: TipoMovimiento
  forma_pago: string | null // opcional; solo aplica a gastos
  created_by: string
  created_by_nombre?: string
  updated_at: string // ISO timestamp, usado para resolver conflictos (last-write-wins)
  // Nota: se usan 0/1 en vez de boolean porque IndexedDB no admite booleanos
  // como clave de índice (Dexie los necesita para poder filtrar por estos campos).
  deleted: 0 | 1
  synced: 0 | 1 // solo local: indica si ya se subió a Supabase
  // --- Wallet report imports (missing in older movements: see completeMovement in sync.ts) ---
  origen?: MovementOrigin // 'billetera' = created by a wallet report import
  por_categorizar?: boolean // imported without a category: badge + batch categorization
  editado_manual?: boolean // edited by a user: imports never touch it again
  posible_duplicado?: boolean // several manual movements could be this same one
}

export type MovementOrigin = 'manual' | 'billetera'

/** A person whose transfers count as own-account transfers (not loaded). Synced. */
export interface OwnHolder {
  id: string
  household_id: string
  nombre: string
  updated_at: string
  deleted: 0 | 1
  synced: 0 | 1 // local only
}

/** Counterparty -> category, used when importing wallet operations. Synced. */
export interface CounterpartyRule {
  id: string
  household_id: string
  clave: string // normalized name (counterpartyKey)
  contraparte: string
  categoria: string
  origen: 'manual' | 'aprendida'
  updated_at: string
  deleted: 0 | 1
  synced: 0 | 1 // local only
}

// --- Wallet imports: read online from Supabase (not stored in Dexie) ---

export type WalletDecision = 'cargada' | 'vinculada' | 'propia' | 'ignorada' | 'revisar'

export interface WalletAccountRow {
  id: string
  billetera: string
  cuenta_ultimos4: string
  moneda: 'ARS' | 'USD'
  /** Holder name used in the monthly yield movement ("Rendimientos Naranja X - Luis"). */
  titular: string | null
  carga_automatica: boolean
  ultimo_reporte_at: string | null
  ultimo_periodo: string | null
}

export interface WalletImportRow {
  id: string
  billetera: string | null
  origen: 'email' | 'manual'
  asunto: string | null
  nombre_archivo: string | null
  recibido_at: string | null
  periodo: string | null
  estado: 'en_prueba' | 'aplicada' | 'descartada' | 'error'
  error: string | null
  resumen: {
    cuentas?: Array<{ moneda: string; cuenta: string; inicial: number; ingresos: number; egresos: number; final: number; operaciones: number }>
    decisiones?: Partial<Record<WalletDecision, number>>
    ya_procesadas?: number
  } | null
  created_at: string
}

export interface WalletOperationRow {
  id: string
  importacion_id: string
  cuenta_ultimos4: string
  moneda: 'ARS' | 'USD'
  nro_operacion: string
  fecha: string
  descripcion: string
  contraparte: string | null
  tipo_operacion: 'yield' | 'qr_payment' | 'transfer_out' | 'transfer_in' | 'other'
  sentido: 'in' | 'out'
  monto: number
  decision: WalletDecision
  estado: 'pendiente' | 'aplicada'
  movimiento_id: string | null
  motivo: string | null
}

export interface Household {
  id: string
  name: string
  saldo_inicial: number
  saldo_inicial_fecha: string
}

export interface Profile {
  id: string
  household_id: string
  display_name: string
}

export interface Categoria {
  id: string // uuid, generado en el cliente
  household_id: string
  nombre: string
  updated_at: string
  deleted: 0 | 1
  synced: 0 | 1 // solo local
}

export type Moneda = 'ARS' | 'USD'
export type OrigenCompra = 'manual' | 'email'

export interface CompraTarjeta {
  id: string // uuid, generado en el cliente
  household_id: string
  fecha: string // YYYY-MM-DD
  descripcion: string
  monto: number // en la moneda de `moneda`
  moneda?: Moneda // las compras cargadas antes de existir este campo no lo tienen: valen como 'ARS' (ver monedaDe)
  tarjeta: string | null // opcional
  cuotas: number // opcional para el usuario; por defecto 1
  tasa: number // opcional para el usuario; por defecto 0 (%)
  // --- Carga automática desde los avisos de Gmail (ausentes en compras viejas: ver sync.ts) ---
  origen?: OrigenCompra // 'email' = la creó un aviso; por defecto 'manual'
  cuotas_confirmadas?: boolean // false = el aviso no informaba cuotas (BBVA) y nadie las confirmó; por defecto true
  editado_manual?: boolean // true = el usuario la editó: los avisos no la vuelven a tocar
  tarjeta_last4?: string | null // últimos 4 dígitos informados por el aviso
  posible_duplicado?: boolean // había más de una compra manual que podía ser este consumo
  created_by: string | null // null en las compras creadas por un aviso
  created_by_nombre?: string
  updated_at: string
  deleted: 0 | 1
  synced: 0 | 1 // solo local
}

/** Últimos 4 dígitos de una tarjeta -> tarjeta de la app (para las compras que llegan por mail). */
export interface TarjetaAlias {
  id: string // uuid; se reutiliza si se vuelve a crear el alias de la misma terminación
  household_id: string
  last4: string
  tarjeta: string // uno de TARJETAS
  updated_at: string
  deleted: 0 | 1
  synced: 0 | 1 // solo local
}

export type FuenteAviso = 'bbva' | 'prisma' | 'bna'
export type EstadoAviso = 'vinculada' | 'sin_tarjeta' | 'ignorada' | 'error' | 'descartada'

/** Un mail de aviso procesado (tabla notificaciones_tarjeta; se lee online, no se guarda en Dexie). */
export interface NotificacionTarjeta {
  id: string
  household_id: string
  gmail_message_id: string
  fuente: FuenteAviso
  recibido_at: string | null
  tipo_aviso: 'consumo' | 'debito_automatico' | 'otro'
  tarjeta_last4: string | null
  marca: string | null
  titular: string | null
  comercio_raw: string | null
  fecha: string | null
  hora: string | null
  moneda: Moneda | null
  monto: number | null
  cuotas: number | null // null = el aviso no informa cuotas
  estado: EstadoAviso
  error: string | null
  compra_id: string | null
  texto_plano: string | null
  created_at: string
}

export interface TarjetaCierre {
  id: string // uuid, generado en el cliente (uno por tarjeta)
  household_id: string
  tarjeta: string // uno de los valores de TARJETAS
  cierre_anterior: string | null // YYYY-MM-DD — arranca el ciclo actual
  cierre_proximo: string | null // YYYY-MM-DD — termina el ciclo actual
  updated_at: string
  deleted: 0 | 1
  synced: 0 | 1 // solo local
}

/** Un consumo tal como figura en el resumen del banco. */
export interface ConsumoResumen {
  id: string // estable dentro de la revisión ("c0", "c1", ...)
  fecha: string // YYYY-MM-DD (en cuotas, es la fecha de la compra original)
  descripcion: string // comercio, sin la marca de cuota ni el "USD x"
  descripcionOriginal: string
  monto: number | null // en pesos (null si el consumo es en dólares)
  usd: number | null // en dólares (null si es en pesos)
  cuota: { n: number; total: number } | null // "C.02/03" -> { n: 2, total: 3 }
  cupon: string
  titular: string // titular/adicional al que corresponde el consumo
}

/** Impuestos, cargos e intereses del resumen (no se comparan con las compras). */
export interface CargoResumen {
  fecha: string
  descripcion: string
  monto: number
}

/**
 * Revisión de un resumen de tarjeta: guarda lo leído del resumen y qué ítems
 * se confirmaron a mano. El cruce con las compras de la app se recalcula en
 * vivo (así, si corregís una compra, la revisión se actualiza sola).
 */
export interface RevisionTarjeta {
  id: string
  household_id: string
  tarjeta: string // una de TARJETAS
  cierre_anterior: string // YYYY-MM-DD
  cierre_actual: string // YYYY-MM-DD
  proximo_cierre: string | null
  vencimiento: string | null
  saldo_pesos: number | null
  saldo_usd: number | null
  consumos: ConsumoResumen[]
  cargos: CargoResumen[]
  confirmados: string[] // claves confirmadas a mano: "s:<idConsumo>" y "a:<idCompra>"
  archivo: string | null // nombre del PDF original
  created_by: string
  created_by_nombre?: string
  updated_at: string
  deleted: 0 | 1
  synced: 0 | 1 // solo local
}
