import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'

interface Props {
  /** Stable id: the open/closed state is remembered per section on this device. */
  id: string
  title: ReactNode
  /** Small counter shown next to the title (e.g. pending items); hidden when 0 or missing. */
  badge?: number
  defaultOpen?: boolean
  children: ReactNode
}

const storageKey = (id: string) => `dashboard-section-open:${id}`

function readOpen(id: string, fallback: boolean): boolean {
  try {
    const stored = localStorage.getItem(storageKey(id))
    return stored === null ? fallback : stored === '1'
  } catch {
    return fallback
  }
}

/** Dashboard card whose body opens and closes by tapping its title. */
export function CollapsibleSection({ id, title, badge, defaultOpen = false, children }: Props) {
  const [open, setOpen] = useState(() => readOpen(id, defaultOpen))

  function toggle() {
    const next = !open
    setOpen(next)
    try {
      localStorage.setItem(storageKey(id), next ? '1' : '0')
    } catch {
      // Private mode or full storage: the state just is not remembered.
    }
  }

  return (
    <div className={`categorias-admin collapsible${open ? ' open' : ''}`}>
      <h2>
        <button type="button" className="collapsible-head" onClick={toggle} aria-expanded={open}>
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <span className="collapsible-title">{title}</span>
          {badge ? <span className="collapsible-badge">{badge}</span> : null}
        </button>
      </h2>
      {/* Hidden, not unmounted: sections keep loading their data and counting their badge while closed. */}
      <div className="collapsible-body" hidden={!open}>
        {children}
      </div>
    </div>
  )
}
