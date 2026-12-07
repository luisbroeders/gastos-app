import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { CreditCard, Send, Trash2, Pencil, CalendarCog, Mail } from 'lucide-react'
import { db } from '../db'
import { guardarCompraTarjeta, borrarCompraTarjeta, guardarTarjetaCierre } from '../sync'
import { TARJETAS } from '../categories'
import { parseMontoArgentino } from '../textParser'
import { parseFechaLocal, numeroDeCiclo, calcularValorCuota } from '../cicloTarjeta'
import { FechaSelector } from './FechaSelector'
import { EditCompraTarjetaModal } from './EditCompraTarjetaModal'
import { BuscadorLista } from './BuscadorLista'
import { coincideBusqueda } from '../buscar'
import { importe, monedaDe, pesos, dolares } from '../formato'
import type { CompraTarjeta, Household, Moneda } from '../types'

interface Props {
  household: Household
  userId: string
  userName: string
}

function todayISODate() {
  return new Date().toISOString().slice(0, 10)
}

interface Borrador {
  anterior: string
  proximo: string
}

export function ComprasTarjeta({ household, userId, userName }: Props) {
  const householdId = household.id
  const [fecha, setFecha] = useState(todayISODate())
  const [descripcion, setDescripcion] = useState('')
  const [monto, setMonto] = useState('')
  const [moneda, setMoneda] = useState<Moneda>('ARS')
  const [tarjeta, setTarjeta] = useState('')
  const [cuotas, setCuotas] = useState('1')
  const [tasa, setTasa] = useState('0')
  const [saving, setSaving] = useState(false)
  const [savedMsg, setSavedMsg] = useState<string | null>(null)
  const [borrando, setBorrando] = useState<string | null>(null)
  const [editando, setEditando] = useState<CompraTarjeta | null>(null)
  const [busqueda, setBusqueda] = useState('')

  const compras = useLiveQuery(
    () =>
      db.comprasTarjeta
        .where('household_id')
        .equals(householdId)
        .and((c) => c.deleted === 0)
        .toArray(),
    [householdId]
  )

  const cierres = useLiveQuery(
    () =>
      db.tarjetasCierres
        .where('household_id')
        .equals(householdId)
        .and((t) => t.deleted === 0)
        .toArray(),
    [householdId]
  )
  const cierresPorTarjeta = new Map((cierres ?? []).map((c) => [c.tarjeta, c]))

  // Borrador de edición de fechas por tarjeta. A diferencia de "precargar"
  // los inputs una sola vez al toque (lo que puede ganarle de mano a la
  // sincronización y dejar el campo vacío si todavía no bajaron los datos),
  // cada campo muestra el valor YA GUARDADO en vivo hasta que el usuario lo
  // edita — así siempre refleja lo último sincronizado, en cualquier
  // dispositivo, sin carreras con el pull en segundo plano.
  const [borradores, setBorradores] = useState<Record<string, Partial<Borrador>>>({})

  function valorMostrado(t: string, campo: keyof Borrador): string {
    const editado = borradores[t]?.[campo]
    if (editado !== undefined) return editado
    const guardado = cierresPorTarjeta.get(t)
    return (campo === 'anterior' ? guardado?.cierre_anterior : guardado?.cierre_proximo) ?? ''
  }

  const [guardandoTarjeta, setGuardandoTarjeta] = useState<string | null>(null)
  const [cierreMsg, setCierreMsg] = useState<string | null>(null)

  async function handleGuardarCierre(t: string) {
    const anterior = valorMostrado(t, 'anterior')
    const proximo = valorMostrado(t, 'proximo')
    setGuardandoTarjeta(t)
    await guardarTarjetaCierre(householdId, t, anterior || null, proximo || null)
    setGuardandoTarjeta(null)
    setCierreMsg(`Fechas de ${t} guardadas ✓`)
    setTimeout(() => setCierreMsg(null), 2500)
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const montoNum = parseMontoArgentino(monto)
    if (!montoNum || montoNum <= 0 || !descripcion.trim()) return

    // Las compras en dólares se pagan en un solo pago: cuotas y tasa no aplican.
    const enDolares = moneda === 'USD'
    const cuotasNum = enDolares ? 1 : parseInt(cuotas, 10)
    const tasaNum = enDolares ? 0 : parseMontoArgentino(tasa)

    setSaving(true)
    const nueva: CompraTarjeta = {
      id: crypto.randomUUID(),
      household_id: householdId,
      fecha,
      descripcion: descripcion.trim(),
      monto: montoNum,
      moneda,
      tarjeta: tarjeta || null,
      cuotas: Number.isFinite(cuotasNum) && cuotasNum > 0 ? cuotasNum : 1,
      tasa: tasaNum !== null && tasaNum >= 0 ? tasaNum : 0,
      origen: 'manual',
      cuotas_confirmadas: true,
      editado_manual: false,
      tarjeta_last4: null,
      posible_duplicado: false,
      created_by: userId,
      created_by_nombre: userName,
      updated_at: new Date().toISOString(),
      deleted: 0,
      synced: 0,
    }
    await guardarCompraTarjeta(nueva, householdId)

    setDescripcion('')
    setMonto('')
    setMoneda('ARS')
    setTarjeta('')
    setCuotas('1')
    setTasa('0')
    setSaving(false)
    setSavedMsg(navigator.onLine ? 'Guardado ✓' : 'Guardado localmente — se sincroniza al recuperar señal')
    setTimeout(() => setSavedMsg(null), 2500)
  }

  async function handleBorrar(id: string, resumen: string) {
    if (!window.confirm(`¿Borrar "${resumen}"? Esta acción no se puede deshacer.`)) return
    setBorrando(id)
    await borrarCompraTarjeta(id, householdId)
    setBorrando(null)
  }

  const ordenadas = (compras ?? []).slice().sort((a, b) => b.fecha.localeCompare(a.fecha))

  // La búsqueda solo filtra la lista; los acumulados usan siempre todas las compras.
  const visibles = ordenadas.filter((c) =>
    coincideBusqueda(busqueda, {
      textos: [c.descripcion, c.tarjeta, c.cuotas > 1 ? `${c.cuotas} cuotas` : null, monedaDe(c) === 'USD' ? 'usd dolares' : null],
      monto: c.monto,
      fecha: c.fecha,
    })
  )
  const buscando = busqueda.trim() !== ''

  // Acumulado del ciclo actual, POR TARJETA: cada tarjeta tiene su propio
  // ciclo (definido por sus dos fechas de cierre). Cada cuota de cada compra
  // de esa tarjeta cae en el ciclo de la compra + (número de cuota - 1);
  // sumamos las que caen en el ciclo 0 (el actual) de ESA tarjeta.
  // Pesos y dólares se acumulan por separado (no se convierten: el resumen
  // también los liquida en columnas distintas).
  const acumuladoPorTarjeta: Record<string, Record<Moneda, number>> = {}
  for (const t of TARJETAS) {
    const cierre = cierresPorTarjeta.get(t)
    if (!cierre?.cierre_anterior || !cierre?.cierre_proximo) continue
    const anterior = parseFechaLocal(cierre.cierre_anterior)
    const proximo = parseFechaLocal(cierre.cierre_proximo)
    const acumulado: Record<Moneda, number> = { ARS: 0, USD: 0 }
    for (const c of ordenadas) {
      if (c.tarjeta !== t) continue
      const cicloCompra = numeroDeCiclo(parseFechaLocal(c.fecha), anterior, proximo)
      if (cicloCompra === null) continue
      const valorCuota = calcularValorCuota(c.monto, c.cuotas, c.tasa)
      for (let i = 0; i < c.cuotas; i++) {
        if (cicloCompra + i === 0) acumulado[monedaDe(c)] += valorCuota
      }
    }
    acumuladoPorTarjeta[t] = acumulado
  }
  const totalAcumulado: Record<Moneda, number> = { ARS: 0, USD: 0 }
  for (const a of Object.values(acumuladoPorTarjeta)) {
    totalAcumulado.ARS += a.ARS
    totalAcumulado.USD += a.USD
  }
  /** "$ 1.000,00" o, si hay dólares, "$ 1.000,00 + US$ 20,00". */
  const textoAcumulado = (a: Record<Moneda, number>) => (a.USD > 0 ? `${pesos(a.ARS)} + ${dolares(a.USD)}` : pesos(a.ARS))
  const hayAlgunCicloConfigurado = Object.keys(acumuladoPorTarjeta).length > 0

  return (
    <div className="tarjeta-section">
      <p className="categorias-hint">
        Estas compras quedan registradas aparte y <strong>no descuentan del saldo</strong>, porque
        no son pagos hechos con dinero en el momento (se pagan después, con el resumen de la tarjeta).
      </p>

      <h2 className="tarjeta-subtitulo"><CalendarCog size={16} /> Fechas de cierre por tarjeta</h2>
      <p className="categorias-hint">
        Cargá la fecha del cierre anterior (arranca el ciclo actual) y la próxima fecha de cierre
        (lo termina). Cuando llegue el resumen real, actualizalas: lo que hoy es "próximo" pasa a
        ser el "anterior" del ciclo siguiente.
      </p>

      <div className="cierres-list">
        {TARJETAS.map((t) => {
          const configurada = !!(valorMostrado(t, 'anterior') && valorMostrado(t, 'proximo'))
          return (
            <details key={t} className="cierre-row">
              <summary className="cierre-summary">
                <span className="cierre-tarjeta-nombre">{t}</span>
                {configurada && <span className="cierre-badge-ok">✓ configurada</span>}
              </summary>
              <div className="cierre-fechas">
                <label>
                  Cierre anterior
                  <FechaSelector
                    value={valorMostrado(t, 'anterior')}
                    onChange={(iso) => setBorradores((prev) => ({ ...prev, [t]: { ...prev[t], anterior: iso } }))}
                  />
                </label>
                <label>
                  Próximo cierre
                  <FechaSelector
                    value={valorMostrado(t, 'proximo')}
                    onChange={(iso) => setBorradores((prev) => ({ ...prev, [t]: { ...prev[t], proximo: iso } }))}
                  />
                </label>
                <button
                  type="button"
                  className="submit-btn secondary-btn cierre-guardar-btn"
                  disabled={guardandoTarjeta === t}
                  onClick={() => handleGuardarCierre(t)}
                >
                  {guardandoTarjeta === t ? '...' : 'Guardar'}
                </button>
              </div>
            </details>
          )
        })}
      </div>
      {cierreMsg && <p className="saved-msg">{cierreMsg}</p>}

      {hayAlgunCicloConfigurado && (
        <div className="tarjeta-total acumulado">
          <div className="acumulado-total-row">
            <span>Total acumulado (todas las tarjetas)</span>
            <strong>{textoAcumulado(totalAcumulado)}</strong>
          </div>
          <div className="acumulado-detalle">
            {TARJETAS.filter((t) => acumuladoPorTarjeta[t] !== undefined).map((t) => (
              <div key={t} className="acumulado-detalle-item">
                <span>{t}</span>
                <span>{textoAcumulado(acumuladoPorTarjeta[t])}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <p className="categorias-hint">
        Solo se cuentan en el acumulado las compras que tienen una tarjeta específica asignada
        (no las que quedaron "Sin especificar").
      </p>

      <form className="expense-form" onSubmit={handleSubmit}>
        <label>
          Fecha
          <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} required />
        </label>

        <label>
          Descripción
          <input
            type="text"
            placeholder="Ej: Zapatillas, regalo cumpleaños..."
            value={descripcion}
            onChange={(e) => setDescripcion(e.target.value)}
            required
          />
        </label>

        <div className="form-row-2">
          <label>
            Monto
            <input
              type="text"
              inputMode="decimal"
              placeholder="0,00"
              value={monto}
              onChange={(e) => setMonto(e.target.value.replace(/[^0-9.,]/g, ''))}
              required
            />
          </label>

          <label>
            Moneda
            <select value={moneda} onChange={(e) => setMoneda(e.target.value as Moneda)}>
              <option value="ARS">Pesos ($)</option>
              <option value="USD">Dólares (US$)</option>
            </select>
          </label>
        </div>

        <label>
          Tarjeta (opcional)
          <select value={tarjeta} onChange={(e) => setTarjeta(e.target.value)}>
            <option value="">Sin especificar</option>
            {TARJETAS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>

        <div className="form-row-2">
          <label>
            Cuotas (opcional)
            <input
              type="number"
              inputMode="numeric"
              min="1"
              step="1"
              placeholder="1"
              value={moneda === 'USD' ? '1' : cuotas}
              disabled={moneda === 'USD'}
              onChange={(e) => setCuotas(e.target.value.replace(/[^0-9]/g, ''))}
            />
          </label>

          <label>
            Tasa % (opcional)
            <input
              type="text"
              inputMode="decimal"
              placeholder="0"
              value={moneda === 'USD' ? '0' : tasa}
              disabled={moneda === 'USD'}
              onChange={(e) => setTasa(e.target.value.replace(/[^0-9.,]/g, ''))}
            />
          </label>
        </div>
        {moneda === 'USD' && (
          <p className="categorias-hint">Las compras en dólares van en un solo pago, sin cuotas ni tasa.</p>
        )}

        <button type="submit" className="submit-btn" disabled={saving}>
          {saving ? 'Guardando...' : (<><Send size={16} /> Registrar</>)}
        </button>
        {savedMsg && <p className="saved-msg">{savedMsg}</p>}
      </form>

      <div className="movement-list">
        <BuscadorLista value={busqueda} onChange={setBusqueda} placeholder="Buscar por descripción, tarjeta, monto, fecha..." />
        {buscando && (
          <p className="buscador-resultados">
            {visibles.length === 0 ? 'Sin resultados' : `${visibles.length} resultado${visibles.length === 1 ? '' : 's'}`}
          </p>
        )}
        {visibles.map((c) => (
          <div key={c.id} className="movement-row">
            <div className="movement-icon gasto" title={c.origen === 'email' ? 'Cargada desde un aviso por mail' : undefined}>
              {c.origen === 'email' ? <Mail size={16} /> : <CreditCard size={16} />}
            </div>
            <div className="movement-main">
              <span className="badge gasto">{c.descripcion}</span>
              {(c.cuotas_confirmadas === false || c.posible_duplicado) && (
                <span className="compra-marcas">
                  {c.cuotas_confirmadas === false && (
                    <button type="button" className="marca-aviso" title="El aviso no informa cuotas: tocá para confirmarlas" onClick={() => setEditando(c)}>
                      ¿cuotas?
                    </button>
                  )}
                  {c.posible_duplicado && (
                    <button type="button" className="marca-aviso duplicado" title="Puede ser la misma que otra compra cargada a mano: revisala" onClick={() => setEditando(c)}>
                      posible duplicado
                    </button>
                  )}
                </span>
              )}
              <span className="detalle">
                {c.tarjeta ?? (c.tarjeta_last4 ? `Tarjeta ···${c.tarjeta_last4} (sin asignar)` : 'Sin tarjeta especificada')}
                {(c.cuotas > 1 || c.tasa > 0) && (
                  <span className="forma-pago">
                    {' '}
                    · {c.cuotas > 1 ? `${c.cuotas} cuotas de ${importe(calcularValorCuota(c.monto, c.cuotas, c.tasa), monedaDe(c))}` : '1 cuota'}
                    {c.tasa > 0 ? ` (${c.tasa}% TNA)` : ''}
                  </span>
                )}
              </span>
            </div>
            <div className="movement-side">
              <span className="monto gasto">{importe(c.monto, monedaDe(c))}</span>
              <span className="fecha">{c.fecha}</span>
              {!c.synced && <span className="pending" title="Pendiente de sincronizar">⏳</span>}
            </div>
            <button
              type="button"
              className="delete-btn edit-btn"
              title="Editar"
              onClick={() => setEditando(c)}
            >
              <Pencil size={15} />
            </button>
            <button
              type="button"
              className="delete-btn"
              title="Borrar"
              disabled={borrando === c.id}
              onClick={() => handleBorrar(c.id, `${c.descripcion} - ${importe(c.monto, monedaDe(c))}`)}
            >
              {borrando === c.id ? '…' : <Trash2 size={15} />}
            </button>
          </div>
        ))}
      </div>

      {editando && (
        <EditCompraTarjetaModal compra={editando} householdId={householdId} onClose={() => setEditando(null)} />
      )}
    </div>
  )
}
