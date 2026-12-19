import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { Tags } from 'lucide-react'
import { db } from '../db'
import { categorizeMovements } from '../sync'
import { counterpartiesOfMovements } from '../billeteras'
import { fechaCorta, pesos } from '../formato'
import { CollapsibleSection } from './CollapsibleSection'

interface Props {
  householdId: string
  categorias: string[]
}

/**
 * Batch categorization of imported movements that arrived without a category
 * (por_categorizar). Optionally remembers each choice as a counterparty rule.
 */
export function BatchCategorize({ householdId, categorias }: Props) {
  const [choice, setChoice] = useState<Record<string, string>>({})
  const [learn, setLearn] = useState(true)
  const [saving, setSaving] = useState(false)
  const [counterparties, setCounterparties] = useState<Map<string, string>>(new Map())

  const pending = useLiveQuery(
    () =>
      db.movimientos
        .where('household_id')
        .equals(householdId)
        .and((m) => m.deleted === 0 && m.por_categorizar === true)
        .sortBy('fecha'),
    [householdId]
  )

  const ids = (pending ?? []).map((m) => m.id).join(',')
  useEffect(() => {
    if (!ids || !navigator.onLine) return
    counterpartiesOfMovements(ids.split(','))
      .then(setCounterparties)
      .catch(() => setCounterparties(new Map())) // offline or not migrated: the rule option is just skipped
  }, [ids])

  if (!pending || pending.length === 0) return null

  const chosen = pending.filter((m) => choice[m.id])

  async function handleSave() {
    setSaving(true)
    await categorizeMovements(
      chosen.map((m) => ({ id: m.id, categoria: choice[m.id], contraparte: counterparties.get(m.id) ?? null })),
      householdId,
      learn
    )
    setChoice({})
    setSaving(false)
  }

  return (
    <CollapsibleSection
      id="por-categorizar"
      title={<><Tags size={16} /> Por categorizar</>}
      badge={pending.length}
      defaultOpen
    >
      <p className="categorias-hint">Movimientos importados que llegaron sin categoría.</p>
      <ul className="categorias-list">
        {pending.map((m) => (
          <li key={m.id} className="categoria-row batch-row">
            <span className="wallet-op-main">
              <span>{m.detalle}</span>
              <span className="rev-item-sub">
                {fechaCorta(m.fecha)} · <span className={`monto ${m.tipo}`}>{m.tipo === 'gasto' ? '-' : '+'}{pesos(m.monto)}</span>
              </span>
            </span>
            <select value={choice[m.id] ?? ''} onChange={(e) => setChoice((c) => ({ ...c, [m.id]: e.target.value }))}>
              <option value="">Elegí...</option>
              {categorias.filter((c) => c !== 'Sin categoría').map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </li>
        ))}
      </ul>
      <div className="aviso-acciones" style={{ marginTop: 10 }}>
        <label className="wallet-toggle">
          <input type="checkbox" checked={learn} onChange={(e) => setLearn(e.target.checked)} />
          Recordar para la misma contraparte
        </label>
        <button type="button" className="primario" disabled={saving || chosen.length === 0} onClick={() => void handleSave()}>
          Guardar {chosen.length > 0 ? `(${chosen.length})` : ''}
        </button>
      </div>
    </CollapsibleSection>
  )
}
