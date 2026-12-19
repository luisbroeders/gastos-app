import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Plus, Trash2 } from 'lucide-react'
import { db } from '../db'
import { deleteCounterpartyRule, saveCounterpartyRule } from '../sync'
import type { CounterpartyRule } from '../types'
import { CollapsibleSection } from './CollapsibleSection'

interface Props {
  householdId: string
  categorias: string[]
}

/**
 * Counterparty rules: which category wallet imports give to the movements of
 * each counterparty. They are learned when an import links to a manual
 * movement or when categorizing in batch, and can be edited here.
 */
export function CounterpartyRulesAdmin({ householdId, categorias }: Props) {
  const [name, setName] = useState('')
  const [category, setCategory] = useState('')
  const [error, setError] = useState<string | null>(null)

  const rules = useLiveQuery(
    () => db.counterpartyRules.where('household_id').equals(householdId).and((r) => r.deleted === 0).toArray(),
    [householdId]
  )
  const sorted = (rules ?? []).slice().sort((a, b) => a.contraparte.localeCompare(b.contraparte, 'es'))

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim() || !category) {
      setError('Ingresá la contraparte y elegí la categoría.')
      return
    }
    setError(null)
    await saveCounterpartyRule(householdId, name, category)
    setName('')
    setCategory('')
  }

  async function handleDelete(r: CounterpartyRule) {
    if (!window.confirm(`¿Borrar la regla "${r.contraparte} → ${r.categoria}"? Los movimientos ya cargados no cambian.`)) return
    await deleteCounterpartyRule(r.id, householdId)
  }

  return (
    <CollapsibleSection id="reglas-contraparte" title="Reglas por contraparte">
      <p className="categorias-hint">
        Categoría que reciben las transferencias y pagos importados según quién los recibe o envía. Se aprenden solas
        al vincular con un movimiento manual o al categorizar en lote.
      </p>
      <form className="alias-form" onSubmit={handleSave}>
        <input type="text" placeholder="Contraparte (como figura en el reporte)" value={name} onChange={(e) => setName(e.target.value)} style={{ flex: 1, width: 'auto' }} />
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">Categoría</option>
          {categorias.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <button type="submit" className="primario">
          <Plus size={14} /> Guardar
        </button>
      </form>
      {error && <p className="error">{error}</p>}
      {rules === undefined ? (
        <p>Cargando...</p>
      ) : sorted.length === 0 ? (
        <p className="categorias-hint">Todavía no hay reglas.</p>
      ) : (
        <ul className="categorias-list">
          {sorted.map((r) => (
            <li key={r.id} className="categoria-row">
              <span className="categoria-nombre">
                {r.contraparte}
                {r.origen === 'aprendida' && <span className="aviso-chip">aprendida</span>}
                {!r.synced && <span className="pending" title="Pendiente de sincronizar"> ⏳</span>}
              </span>
              <div className="categoria-actions">
                <select value={r.categoria} onChange={(e) => void saveCounterpartyRule(householdId, r.contraparte, e.target.value)}>
                  {!categorias.includes(r.categoria) && <option value={r.categoria}>{r.categoria}</option>}
                  {categorias.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                <button type="button" className="delete-btn" title="Borrar" onClick={() => void handleDelete(r)}>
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
