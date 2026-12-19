import { useCallback, useEffect, useRef, useState } from 'react'
import { Wallet, RefreshCw, Upload, ChevronDown, ChevronRight, AlertTriangle } from 'lucide-react'
import {
  confirmImport,
  discardImport,
  forceLoadOperation,
  listWalletAccounts,
  listWalletImports,
  listWalletOperations,
  renameWalletAccount,
  setAutomaticLoading,
  uploadWalletPdf,
  walletName,
} from '../billeteras'
import { runSync } from '../sync'
import { fechaCorta, pesos } from '../formato'
import { fechaHoraCorta } from '../avisos'
import type { WalletAccountRow, WalletDecision, WalletImportRow, WalletOperationRow } from '../types'
import { CollapsibleSection } from './CollapsibleSection'

interface Props {
  householdId: string
}

const IMPORT_STATE_LABEL: Record<WalletImportRow['estado'], string> = {
  en_prueba: 'En prueba',
  aplicada: 'Aplicada',
  descartada: 'Descartada',
  error: 'Error',
}

const DECISION_GROUPS: Array<{ decision: WalletDecision; title: string }> = [
  { decision: 'cargada', title: 'Cargadas' },
  { decision: 'vinculada', title: 'Vinculadas a un movimiento manual' },
  { decision: 'revisar', title: 'Para revisar' },
  { decision: 'propia', title: 'Ignoradas (propias)' },
  { decision: 'ignorada', title: 'Ignoradas' },
]

const KIND_LABEL: Record<WalletOperationRow['tipo_operacion'], string> = {
  yield: 'Rendimiento',
  qr_payment: 'Pago con QR',
  transfer_out: 'Transferencia enviada',
  transfer_in: 'Transferencia recibida',
  other: 'Otra',
}

/**
 * Wallet report imports (Naranja X): accounts with their test mode / automatic
 * loading toggle, the processed reports and their operations, plus a manual
 * PDF upload. Read online from Supabase: needs a connection.
 */
export function WalletImports({ householdId }: Props) {
  const [accounts, setAccounts] = useState<WalletAccountRow[]>([])
  const [imports, setImports] = useState<WalletImportRow[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [operations, setOperations] = useState<Record<string, WalletOperationRow[]>>({})
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    if (!navigator.onLine) {
      setError('Sin conexión: las importaciones se consultan en línea.')
      return
    }
    setLoading(true)
    setError(null)
    try {
      const [a, i] = await Promise.all([listWalletAccounts(householdId), listWalletImports(householdId)])
      setAccounts(a)
      setImports(i)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron leer las importaciones.')
    } finally {
      setLoading(false)
    }
  }, [householdId])

  useEffect(() => {
    void load()
  }, [load])

  async function loadOperations(importId: string) {
    const ops = await listWalletOperations(importId)
    setOperations((prev) => ({ ...prev, [importId]: ops }))
  }

  async function toggleOpen(importId: string) {
    if (open === importId) {
      setOpen(null)
      return
    }
    setOpen(importId)
    if (!operations[importId]) {
      try {
        await loadOperations(importId)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'No se pudieron leer las operaciones.')
      }
    }
  }

  /** Runs an action, then refreshes the lists and pulls the new movements into the app. */
  async function act(key: string, fn: () => Promise<unknown>, importId?: string) {
    setBusy(key)
    setError(null)
    setNotice(null)
    try {
      await fn()
      await load()
      if (importId) await loadOperations(importId)
      await runSync(householdId)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar la acción.')
    } finally {
      setBusy(null)
    }
  }

  async function handleUpload(file: File | undefined) {
    if (!file) return
    await act('upload', async () => {
      const r = await uploadWalletPdf(file)
      if (r.estado === 'duplicada') setNotice('Ese PDF ya se había procesado.')
      else if (r.estado === 'error') setNotice(r.error ?? 'No se pudo procesar el PDF.')
      else setNotice(`${walletName(r.billetera)} ${r.periodo ?? ''}: ${r.estado === 'en_prueba' ? 'quedó en prueba, revisala y confirmá.' : 'cargada.'}`)
    })
    if (fileInput.current) fileInput.current.value = ''
  }

  return (
    <CollapsibleSection
      id="billeteras"
      title={<><Wallet size={16} /> Billeteras digitales</>}
      badge={imports?.filter((i) => i.estado === 'en_prueba').length}
      defaultOpen
    >
      <p className="categorias-hint">
        Los reportes en PDF de Naranja X que llegan por mail se procesan solos. Mientras una cuenta está en prueba,
        cada reporte espera tu confirmación; activá la carga automática cuando confíes en el resultado.
      </p>

      <div className="aviso-acciones">
        <button type="button" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={13} /> Actualizar
        </button>
        <button type="button" onClick={() => fileInput.current?.click()} disabled={busy === 'upload'}>
          <Upload size={13} /> {busy === 'upload' ? 'Procesando...' : 'Subir PDF'}
        </button>
        <input ref={fileInput} type="file" accept="application/pdf" hidden onChange={(e) => void handleUpload(e.target.files?.[0])} />
      </div>
      {error && <p className="error">{error}</p>}
      {notice && <p className="avisos-estado">{notice}</p>}

      {accounts.length > 0 && (
        <ul className="categorias-list wallet-accounts">
          {accounts.map((a) => (
            <li key={a.id} className="categoria-row">
              <span className="categoria-nombre">
                {walletName(a.billetera)} {a.moneda} ···{a.cuenta_ultimos4}
                <input
                  key={`${a.id}-${a.titular ?? ''}`}
                  className="wallet-titular"
                  type="text"
                  maxLength={40}
                  placeholder="Titular"
                  aria-label="Titular de la cuenta"
                  title="Nombre que se usa en el rendimiento del mes (Rendimientos Naranja X - Nombre)"
                  defaultValue={a.titular ?? ''}
                  disabled={busy === `name-${a.id}`}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                  onBlur={(e) => {
                    const value = e.currentTarget.value.trim()
                    if (value && value !== (a.titular ?? '')) void act(`name-${a.id}`, () => renameWalletAccount(a.id, value))
                    else e.currentTarget.value = a.titular ?? ''
                  }}
                />
                <span className="rev-item-sub">
                  {' '}
                  Último reporte procesado: {a.ultimo_reporte_at ? `${a.ultimo_periodo ?? ''} · ${fechaHoraCorta(a.ultimo_reporte_at)}` : 'nunca'}
                </span>
              </span>
              <label className="wallet-toggle">
                <input
                  type="checkbox"
                  checked={a.carga_automatica}
                  disabled={busy === a.id}
                  onChange={(e) => void act(a.id, () => setAutomaticLoading(a.id, e.target.checked))}
                />
                {a.carga_automatica ? 'Automática' : 'En prueba'}
              </label>
            </li>
          ))}
        </ul>
      )}

      {imports === null ? (
        loading && <p>Cargando...</p>
      ) : imports.length === 0 ? (
        <p className="categorias-hint">Todavía no llegó ningún reporte.</p>
      ) : (
        <ul className="categorias-list">
          {imports.map((imp) => {
            const d = imp.resumen?.decisiones ?? {}
            const ops = operations[imp.id]
            return (
              <li key={imp.id} className="rev-item aviso-item">
                <button type="button" className="wallet-import-head" onClick={() => void toggleOpen(imp.id)}>
                  {open === imp.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <span className={`aviso-chip ${imp.estado}`}>{IMPORT_STATE_LABEL[imp.estado]}</span>
                  <span className="rev-item-titulo">
                    {walletName(imp.billetera)} {imp.periodo ?? ''}{' '}
                    <em>
                      {imp.origen === 'manual' ? 'subido a mano' : 'por mail'} · {fechaHoraCorta(imp.created_at)}
                    </em>
                  </span>
                </button>
                {imp.estado === 'error' ? (
                  <span className="aviso-motivo">
                    <AlertTriangle size={12} /> {imp.error}
                  </span>
                ) : (
                  <span className="rev-item-sub">
                    {[
                      d.cargada && `${d.cargada} cargadas`,
                      d.vinculada && `${d.vinculada} vinculadas`,
                      d.propia && `${d.propia} propias`,
                      d.revisar && `${d.revisar} para revisar`,
                      d.ignorada && `${d.ignorada} ignoradas`,
                      imp.resumen?.ya_procesadas && `${imp.resumen.ya_procesadas} ya procesadas antes`,
                    ]
                      .filter(Boolean)
                      .join(' · ') || 'Sin operaciones nuevas'}
                  </span>
                )}
                {imp.estado === 'en_prueba' && (
                  <div className="aviso-acciones">
                    <button type="button" className="primario" disabled={busy === imp.id} onClick={() => void act(imp.id, () => confirmImport(imp.id), imp.id)}>
                      Confirmar y cargar
                    </button>
                    <button
                      type="button"
                      disabled={busy === imp.id}
                      onClick={() => {
                        if (window.confirm('¿Descartar esta importación? Sus operaciones no se van a cargar.')) void act(imp.id, () => discardImport(imp.id), imp.id)
                      }}
                    >
                      Descartar
                    </button>
                  </div>
                )}
                {open === imp.id && ops && (
                  <div className="wallet-ops">
                    {imp.resumen?.cuentas?.map((c) => (
                      <p key={c.cuenta + c.moneda} className="rev-item-sub">
                        Cuenta {c.moneda} ···{c.cuenta}: inicial {pesos(c.inicial)} + ingresos {pesos(c.ingresos)} − egresos {pesos(c.egresos)} = final{' '}
                        {pesos(c.final)} ({c.operaciones} operaciones, verificado)
                      </p>
                    ))}
                    {imp.estado === 'en_prueba' && <p className="rev-item-sub">Vista previa: al confirmar se cargan las marcadas como "Cargadas".</p>}
                    {DECISION_GROUPS.map(({ decision, title }) => {
                      const group = ops.filter((o) => o.decision === decision)
                      if (group.length === 0) return null
                      return (
                        <div key={decision}>
                          <h4 className="wallet-ops-title">
                            {title} ({group.length})
                          </h4>
                          {group.map((o) => (
                            <div key={o.id} className="wallet-op">
                              <span className="wallet-op-main">
                                <span>
                                  {fechaCorta(o.fecha)} · {KIND_LABEL[o.tipo_operacion]}
                                  {o.contraparte ? ` · ${o.contraparte}` : ''}
                                </span>
                                {o.motivo && <span className="aviso-motivo">{o.motivo}</span>}
                              </span>
                              <span className={`monto ${o.sentido === 'in' ? 'ingreso' : 'gasto'}`}>
                                {o.sentido === 'in' ? '+' : '-'}
                                {pesos(o.monto)}
                              </span>
                              {(decision === 'propia' || decision === 'revisar' || decision === 'ignorada') && imp.estado !== 'descartada' && (
                                <button type="button" disabled={busy === o.id} onClick={() => void act(o.id, () => forceLoadOperation(o.id), imp.id)}>
                                  Cargar igual
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )
                    })}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </CollapsibleSection>
  )
}
