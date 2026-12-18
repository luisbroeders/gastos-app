import { useCallback, useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Mail, RefreshCw, AlertTriangle, Check } from 'lucide-react'
import { db } from '../db'
import { TARJETAS } from '../categories'
import { editarCompraTarjeta, guardarAliasTarjeta } from '../sync'
import {
  avisosConCuotas,
  avisosPorRevisar,
  descartarAviso,
  fechaHoraCorta,
  ultimoAvisoProcesado,
  vincularAviso,
} from '../avisos'
import { fechaCorta, importe } from '../formato'
import { EditCompraTarjetaModal } from './EditCompraTarjetaModal'
import type { CompraTarjeta, NotificacionTarjeta } from '../types'

const SOURCE_LABEL: Record<string, string> = { bbva: 'BBVA', prisma: 'Prisma', bna: 'BNA' }

interface Props {
  householdId: string
  userId: string
  userName: string
}

// Si el último aviso es más viejo que esto, se avisa que el script de Gmail puede haber dejado de correr.
const HORAS_ALERTA_SIN_AVISOS = 48

const ETIQUETA_ESTADO: Record<string, string> = {
  sin_tarjeta: 'Sin tarjeta',
  error: 'No se pudo leer',
  ignorada: 'Ignorado',
}

/**
 * Pestaña "Avisos" de Tarjeta: los mails de aviso que no terminaron en una
 * compra (tarjeta sin asignar, plantilla desconocida, débito, rechazos...) para
 * decidir qué hacer, y las compras donde el banco informa otras cuotas.
 * Lee de Supabase: necesita conexión.
 */
export function AvisosPorRevisar({ householdId, userId, userName }: Props) {
  const [avisos, setAvisos] = useState<NotificacionTarjeta[] | null>(null)
  const [conCuotas, setConCuotas] = useState<NotificacionTarjeta[]>([])
  const [ultimo, setUltimo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cargando, setCargando] = useState(false)
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [creandoDesde, setCreandoDesde] = useState<NotificacionTarjeta | null>(null)
  const [tarjetaElegida, setTarjetaElegida] = useState<Record<string, string>>({})

  const compras = useLiveQuery(
    () => db.comprasTarjeta.where('household_id').equals(householdId).toArray(),
    [householdId]
  )
  const alias = useLiveQuery(
    () => db.tarjetasAlias.where('household_id').equals(householdId).and((a) => a.deleted === 0).toArray(),
    [householdId]
  )

  const cargar = useCallback(async () => {
    if (!navigator.onLine) {
      setError('Sin conexión: los avisos se consultan en línea.')
      return
    }
    setCargando(true)
    setError(null)
    try {
      const [a, c, u] = await Promise.all([
        avisosPorRevisar(householdId),
        avisosConCuotas(householdId),
        ultimoAvisoProcesado(householdId),
      ])
      setAvisos(a)
      setConCuotas(c)
      setUltimo(u)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron leer los avisos.')
    } finally {
      setCargando(false)
    }
  }, [householdId])

  useEffect(() => {
    void cargar()
  }, [cargar])

  async function accion(id: string, fn: () => Promise<void>) {
    setOcupado(id)
    setError(null)
    try {
      await fn()
      await cargar()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar la acción.')
    } finally {
      setOcupado(null)
    }
  }

  function borradorDesde(a: NotificacionTarjeta): CompraTarjeta {
    const tarjetaAlias = alias?.find((x) => x.last4 === a.tarjeta_last4)?.tarjeta ?? null
    return {
      id: crypto.randomUUID(),
      household_id: householdId,
      fecha: a.fecha ?? new Date().toISOString().slice(0, 10),
      descripcion: (a.comercio_raw ?? '').replace(/\s+/g, ' ').trim(),
      monto: a.monto ?? 0,
      moneda: a.moneda ?? 'ARS',
      tarjeta: tarjetaAlias,
      cuotas: a.cuotas ?? 1,
      tasa: 0,
      origen: 'manual',
      cuotas_confirmadas: true,
      editado_manual: false,
      tarjeta_last4: a.tarjeta_last4,
      posible_duplicado: false,
      created_by: userId,
      created_by_nombre: userName,
      updated_at: new Date().toISOString(),
      deleted: 0,
      synced: 0,
    }
  }

  // Compras (no editadas a mano, no borradas) donde un aviso informa otra cantidad de cuotas.
  const porId = new Map((compras ?? []).map((c) => [c.id, c]))
  const diferenciasCuotas = conCuotas
    .map((a) => ({ aviso: a, compra: a.compra_id ? porId.get(a.compra_id) : undefined }))
    .filter(
      (x): x is { aviso: NotificacionTarjeta; compra: CompraTarjeta } =>
        !!x.compra &&
        x.compra.deleted === 0 &&
        !x.compra.editado_manual &&
        x.compra.moneda !== 'USD' &&
        x.aviso.cuotas !== null &&
        x.aviso.cuotas !== x.compra.cuotas
    )
    .filter((x, i, arr) => arr.findIndex((y) => y.compra.id === x.compra.id) === i)

  const horasDesdeUltimo = ultimo ? (Date.now() - Date.parse(ultimo)) / 3_600_000 : null

  return (
    <div className="tarjeta-section">
      <p className={`avisos-estado ${horasDesdeUltimo !== null && horasDesdeUltimo > HORAS_ALERTA_SIN_AVISOS ? 'viejo' : ''}`}>
        <Mail size={14} />
        {ultimo ? `Último aviso procesado: ${fechaHoraCorta(ultimo)}` : 'Todavía no llegó ningún aviso por mail.'}
        {horasDesdeUltimo !== null && horasDesdeUltimo > HORAS_ALERTA_SIN_AVISOS && ' · ¿el script de Gmail sigue activo?'}
        <button type="button" className="icon-btn" title="Actualizar" onClick={() => void cargar()} disabled={cargando}>
          <RefreshCw size={14} />
        </button>
      </p>

      {error && <p className="error">{error}</p>}

      {diferenciasCuotas.length > 0 && (
        <>
          <h3 className="rev-seccion">Cuotas informadas por el banco ({diferenciasCuotas.length})</h3>
          <div className="rev-lista">
            {diferenciasCuotas.map(({ aviso, compra }) => (
              <div key={compra.id} className="rev-item aviso-item">
                <div className="rev-item-main">
                  <span className="rev-item-titulo">{compra.descripcion}</span>
                  <span className="rev-item-sub">
                    {fechaCorta(compra.fecha)} · {compra.tarjeta ?? 'Sin tarjeta'} · cargada en {compra.cuotas}{' '}
                    {compra.cuotas === 1 ? 'cuota' : 'cuotas'}
                  </span>
                </div>
                <div className="aviso-acciones">
                  <button
                    type="button"
                    className="primario"
                    disabled={ocupado === compra.id}
                    onClick={() => accion(compra.id, () => editarCompraTarjeta({ ...compra, cuotas: aviso.cuotas! }, householdId))}
                  >
                    El banco informa {aviso.cuotas} {aviso.cuotas === 1 ? 'cuota' : 'cuotas'}: aplicar
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      <h3 className="rev-seccion">Avisos por revisar ({avisos?.length ?? 0})</h3>
      {avisos === null && !error && <p className="loading-inline">Cargando avisos...</p>}
      {avisos?.length === 0 && (
        <p className="rev-todo-ok"><Check size={14} /> No hay avisos pendientes.</p>
      )}
      <div className="rev-lista">
        {avisos?.map((a) => (
          <div key={a.id} className="rev-item aviso-item">
            <div className="rev-item-main">
              <span className="rev-item-titulo">
                <span className={`aviso-chip ${a.estado}`}>{ETIQUETA_ESTADO[a.estado] ?? a.estado}</span>
                {a.comercio_raw?.replace(/\s+/g, ' ').trim() || 'Aviso sin detalle'}
              </span>
              <span className="rev-item-sub">
                {SOURCE_LABEL[a.fuente] ?? a.fuente}
                {a.tipo_aviso === 'debito_automatico' ? ' · débito automático' : ''}
                {a.fecha ? ` · ${fechaCorta(a.fecha)}${a.hora ? ` ${a.hora.slice(0, 5)}` : ''}` : ''}
                {a.tarjeta_last4 ? ` · tarjeta ···${a.tarjeta_last4}` : ''}
                {a.monto !== null && a.moneda ? ` · ${importe(a.monto, a.moneda)}` : ''}
                {a.cuotas && a.cuotas > 1 ? ` · ${a.cuotas} cuotas` : ''}
              </span>
              {a.error && (
                <span className="aviso-motivo"><AlertTriangle size={12} /> {a.error}</span>
              )}
              {a.texto_plano && (
                <details>
                  <summary className="rev-item-sub">Ver texto del mail</summary>
                  <p className="aviso-texto">{a.texto_plano}</p>
                </details>
              )}
            </div>

            <div className="aviso-acciones">
              {a.estado === 'sin_tarjeta' && a.tarjeta_last4 && (
                <>
                  <select
                    value={tarjetaElegida[a.id] ?? ''}
                    onChange={(e) => setTarjetaElegida((prev) => ({ ...prev, [a.id]: e.target.value }))}
                  >
                    <option value="">¿Qué tarjeta es ···{a.tarjeta_last4}?</option>
                    {TARJETAS.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="primario"
                    disabled={!tarjetaElegida[a.id] || ocupado === a.id}
                    onClick={() => accion(a.id, () => guardarAliasTarjeta(householdId, a.tarjeta_last4!, tarjetaElegida[a.id]))}
                  >
                    Asignar
                  </button>
                </>
              )}
              {a.estado !== 'sin_tarjeta' && (
                <button type="button" disabled={ocupado === a.id} onClick={() => setCreandoDesde(a)}>
                  Crear compra a mano
                </button>
              )}
              <button type="button" disabled={ocupado === a.id} onClick={() => accion(a.id, () => descartarAviso(a.id))}>
                Descartar
              </button>
            </div>
          </div>
        ))}
      </div>
      <p className="categorias-hint">
        Asignar una tarjeta guarda el alias de esos últimos 4 dígitos (se administra en Dashboard) y completa
        todas las compras que habían llegado sin tarjeta.
      </p>

      {creandoDesde && (
        <EditCompraTarjetaModal
          modo="crear"
          compra={borradorDesde(creandoDesde)}
          householdId={householdId}
          onClose={() => setCreandoDesde(null)}
          onGuardada={async (compra) => {
            const aviso = creandoDesde
            await accion(aviso.id, () => vincularAviso(aviso.id, compra.id))
          }}
        />
      )}
    </div>
  )
}
