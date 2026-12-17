import { useLiveQuery } from 'dexie-react-hooks'
import { useState } from 'react'
import { Trash2, Pencil } from 'lucide-react'
import { db } from '../db'
import { borrarMovimiento } from '../sync'
import { EditMovimientoModal } from './EditMovimientoModal'
import { BuscadorLista } from './BuscadorLista'
import { coincideBusqueda } from '../buscar'
import type { Household, Movimiento } from '../types'

interface Props {
  household: Household
  categorias: string[]
}

const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' })

export function MovementList({ household, categorias }: Props) {
  const [borrando, setBorrando] = useState<string | null>(null)
  const [editando, setEditando] = useState<Movimiento | null>(null)
  const [busqueda, setBusqueda] = useState('')
  const [onlyUncategorized, setOnlyUncategorized] = useState(false)

  // useLiveQuery re-renderiza automáticamente cuando cambia IndexedDB
  // (ya sea por una carga local nueva o por datos que trajo el sync).
  const movimientos = useLiveQuery(
    () =>
      db.movimientos
        .where('household_id')
        .equals(household.id)
        .and((m) => m.deleted === 0)
        .sortBy('fecha'),
    [household.id]
  )

  if (!movimientos) return <p>Cargando...</p>

  async function handleBorrar(id: string, resumen: string) {
    if (!window.confirm(`¿Borrar "${resumen}"? Esta acción no se puede deshacer.`)) return
    setBorrando(id)
    await borrarMovimiento(id, household.id)
    setBorrando(null)
  }

  // Agrupamos por mes solo para los totales de cada grupo (el saldo corriente
  // ahora se muestra arriba de todo, en el componente SaldoActual).
  const uncategorizedCount = movimientos.filter((m) => m.por_categorizar).length
  const filtrados = movimientos.filter((m) =>
    (!onlyUncategorized || m.por_categorizar) &&
    coincideBusqueda(busqueda, {
      textos: [m.categoria, m.detalle, m.forma_pago, m.tipo],
      monto: m.monto,
      fecha: m.fecha,
    })
  )
  const buscando = busqueda.trim() !== ''
  const ordenados = [...filtrados].sort((a, b) => {
    if (a.fecha !== b.fecha) return a.fecha.localeCompare(b.fecha)
    return a.updated_at.localeCompare(b.updated_at)
  })

  const grupos = new Map<string, typeof ordenados>()
  for (const m of ordenados) {
    const mes = m.fecha.slice(0, 7) // YYYY-MM
    if (!grupos.has(mes)) grupos.set(mes, [])
    grupos.get(mes)!.push(m)
  }
  const meses = [...grupos.keys()].sort().reverse()

  return (
    <div className="movement-list">
      <BuscadorLista value={busqueda} onChange={setBusqueda} placeholder="Buscar por detalle, categoría, monto, fecha..." />
      {(uncategorizedCount > 0 || onlyUncategorized) && (
        <button
          type="button"
          className={`marca-aviso filtro-categorizar${onlyUncategorized ? ' activo' : ''}`}
          onClick={() => setOnlyUncategorized((v) => !v)}
        >
          {onlyUncategorized ? 'Ver todos' : `Por categorizar (${uncategorizedCount})`}
        </button>
      )}
      {buscando && (
        <p className="buscador-resultados">
          {filtrados.length === 0 ? 'Sin resultados' : `${filtrados.length} resultado${filtrados.length === 1 ? '' : 's'}`}
        </p>
      )}
      {meses.map((mes) => {
        const items = grupos.get(mes)!.slice().reverse()
        const totalGastos = items.filter((i) => i.tipo === 'gasto').reduce((s, i) => s + i.monto, 0)
        const totalIngresos = items.filter((i) => i.tipo === 'ingreso').reduce((s, i) => s + i.monto, 0)
        return (
          <div key={mes} className="mes-group">
            <div className="mes-header">
              <h3>{mes}</h3>
              <div className="mes-totales">
                <span className="ingreso">+{money.format(totalIngresos)}</span>
                <span className="gasto">-{money.format(totalGastos)}</span>
              </div>
            </div>
            {items.map((m) => (
              <div key={m.id} className="movement-row">
                <div className={`movement-icon ${m.tipo}`}>{m.categoria.trim().charAt(0).toUpperCase() || '?'}</div>
                <div className="movement-main">
                  <span className={`badge ${m.tipo}`}>{m.categoria}</span>
                  {(m.origen === 'billetera' || m.por_categorizar || m.posible_duplicado) && (
                    <span className="movement-flags">
                      {m.origen === 'billetera' && <span className="aviso-chip" title="Importado de un reporte de billetera">Importado</span>}
                      {m.por_categorizar && (
                        <button type="button" className="marca-aviso" title="Llegó sin categoría: tocá para elegirla" onClick={() => setEditando(m)}>
                          Por categorizar
                        </button>
                      )}
                      {m.posible_duplicado && (
                        <button type="button" className="marca-aviso duplicado" title="Puede ser el mismo que otro movimiento cargado a mano: revisalo" onClick={() => setEditando(m)}>
                          ¿Duplicado?
                        </button>
                      )}
                    </span>
                  )}
                  <span className="detalle">
                    {m.detalle}
                    {m.forma_pago && <span className="forma-pago"> · {m.forma_pago}</span>}
                  </span>
                </div>
                <div className="movement-side">
                  <span className={`monto ${m.tipo}`}>
                    {m.tipo === 'gasto' ? '-' : '+'}
                    {money.format(m.monto)}
                  </span>
                  <span className="fecha">{m.fecha}</span>
                  {!m.synced && <span className="pending" title="Pendiente de sincronizar">⏳</span>}
                </div>
                <button
                  type="button"
                  className="delete-btn edit-btn"
                  title="Editar movimiento"
                  onClick={() => setEditando(m)}
                >
                  <Pencil size={15} />
                </button>
                <button
                  type="button"
                  className="delete-btn"
                  title="Borrar movimiento"
                  disabled={borrando === m.id}
                  onClick={() => handleBorrar(m.id, `${m.categoria} - ${money.format(m.monto)}`)}
                >
                  {borrando === m.id ? '…' : <Trash2 size={15} />}
                </button>
              </div>
            ))}
          </div>
        )
      })}

      {editando && (
        <EditMovimientoModal
          movimiento={editando}
          categorias={categorias}
          householdId={household.id}
          onClose={() => setEditando(null)}
        />
      )}
    </div>
  )
}
