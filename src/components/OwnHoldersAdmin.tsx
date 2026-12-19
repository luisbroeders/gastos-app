import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Plus, Trash2 } from 'lucide-react'
import { db } from '../db'
import { deleteOwnHolder, saveOwnHolder } from '../sync'
import type { OwnHolder } from '../types'
import { CollapsibleSection } from './CollapsibleSection'

interface Props {
  householdId: string
}

/**
 * Own holders: transfers to or from these people are moves between own
 * accounts, so wallet imports do not load them (they show up as
 * "Ignoradas (propias)"). The holder printed on each report always counts too.
 */
export function OwnHoldersAdmin({ householdId }: Props) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)

  const holders = useLiveQuery(
    () => db.ownHolders.where('household_id').equals(householdId).and((h) => h.deleted === 0).toArray(),
    [householdId]
  )
  const sorted = (holders ?? []).slice().sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    if (name.trim().split(/\s+/).length < 2) {
      setError('Ingresá nombre y apellido completos.')
      return
    }
    setError(null)
    await saveOwnHolder(householdId, name)
    setName('')
  }

  async function handleDelete(h: OwnHolder) {
    if (!window.confirm(`¿Quitar a "${h.nombre}"? Sus transferencias se van a cargar como gastos o ingresos.`)) return
    await deleteOwnHolder(h.id, householdId)
  }

  return (
    <CollapsibleSection id="titulares-propios" title="Titulares propios">
      <p className="categorias-hint">
        Las transferencias desde o hacia estas personas se consideran movimientos entre cuentas propias y no se
        cargan. Se reconocen aunque el banco recorte o invierta el nombre.
      </p>
      <form className="alias-form" onSubmit={handleSave}>
        <input type="text" placeholder="Nombre y apellido" value={name} onChange={(e) => setName(e.target.value)} style={{ flex: 1, width: 'auto' }} />
        <button type="submit" className="primario">
          <Plus size={14} /> Agregar
        </button>
      </form>
      {error && <p className="error">{error}</p>}
      {holders === undefined ? (
        <p>Cargando...</p>
      ) : sorted.length === 0 ? (
        <p className="categorias-hint">No hay titulares cargados.</p>
      ) : (
        <ul className="categorias-list">
          {sorted.map((h) => (
            <li key={h.id} className="categoria-row">
              <span className="categoria-nombre">
                {h.nombre}
                {!h.synced && <span className="pending" title="Pendiente de sincronizar"> ⏳</span>}
              </span>
              <div className="categoria-actions">
                <button type="button" className="delete-btn" title="Quitar" onClick={() => void handleDelete(h)}>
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
