import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Plus, Trash2 } from 'lucide-react'
import { db } from '../db'
import { TARJETAS } from '../categories'
import { borrarAliasTarjeta, guardarAliasTarjeta } from '../sync'
import type { TarjetaAlias } from '../types'
import { CollapsibleSection } from './CollapsibleSection'

interface Props {
  householdId: string
}

/**
 * ABM de alias de tarjeta: qué tarjeta de la app corresponde a cada terminación
 * (últimos 4 dígitos). Lo usan los avisos por mail para saber a qué tarjeta
 * cargar cada compra. Guardar un alias completa las compras que habían llegado
 * sin tarjeta con esa terminación.
 */
export function AliasTarjetasAdmin({ householdId }: Props) {
  const [last4, setLast4] = useState('')
  const [tarjeta, setTarjeta] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const alias = useLiveQuery(
    () => db.tarjetasAlias.where('household_id').equals(householdId).and((a) => a.deleted === 0).toArray(),
    [householdId]
  )
  const ordenados = (alias ?? []).slice().sort((a, b) => a.last4.localeCompare(b.last4))

  async function handleGuardar(e: React.FormEvent) {
    e.preventDefault()
    if (!/^\d{4}$/.test(last4)) {
      setError('Ingresá los últimos 4 dígitos de la tarjeta.')
      return
    }
    if (!tarjeta) {
      setError('Elegí la tarjeta.')
      return
    }
    setError(null)
    setGuardando(true)
    await guardarAliasTarjeta(householdId, last4, tarjeta)
    setGuardando(false)
    setLast4('')
    setTarjeta('')
  }

  async function handleBorrar(a: TarjetaAlias) {
    if (!window.confirm(`¿Borrar el alias ···${a.last4} → ${a.tarjeta}? Las compras ya cargadas no cambian.`)) return
    await borrarAliasTarjeta(a.id, householdId)
  }

  return (
    <CollapsibleSection id="tarjetas-avisos" title="Tarjetas de los avisos por mail">
      <p className="categorias-hint">
        Los avisos de consumo solo informan los últimos 4 dígitos de la tarjeta. Acá indicás a qué tarjeta
        corresponde cada uno (también las adicionales). Si cargás o cambiás uno, las compras que llegaron sin
        tarjeta con esa terminación la reciben solas.
      </p>

      <form className="alias-form" onSubmit={handleGuardar}>
        <input
          type="text"
          inputMode="numeric"
          placeholder="Últimos 4"
          maxLength={4}
          value={last4}
          onChange={(e) => setLast4(e.target.value.replace(/\D/g, ''))}
        />
        <select value={tarjeta} onChange={(e) => setTarjeta(e.target.value)}>
          <option value="">Tarjeta</option>
          {TARJETAS.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <button type="submit" className="primario" disabled={guardando}>
          <Plus size={14} /> Guardar
        </button>
      </form>
      {error && <p className="error">{error}</p>}

      {alias === undefined ? (
        <p>Cargando...</p>
      ) : ordenados.length === 0 ? (
        <p className="categorias-hint">Todavía no hay alias cargados.</p>
      ) : (
        <ul className="categorias-list">
          {ordenados.map((a) => (
            <li key={a.id} className="categoria-row">
              <span className="categoria-nombre">
                ···{a.last4} → {a.tarjeta}
                {!a.synced && <span className="pending" title="Pendiente de sincronizar"> ⏳</span>}
              </span>
              <div className="categoria-actions">
                <button type="button" className="delete-btn" title="Borrar" onClick={() => handleBorrar(a)}>
                  <Trash2 size={14} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </CollapsibleSection>
  )
}
