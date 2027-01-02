import { useState } from 'react'
import { useStore } from '../../store/store.js'
import { GridIcon } from '../../components/icons.jsx'
import { catalogByKey } from '../../store/app-catalog.js'
import { menuRow } from './layout.js'
import { droppedGridList, droppedGridPanel, gridTakes } from '../grid/drop.js'

export function GridButton() {
  const view = useStore((s) => s.view)
  const setView = useStore((s) => s.setView)
  const panels = useStore((s) => s.gridPanels)
  const setGridPanels = useStore((s) => s.setGridPanels)
  const [over, setOver] = useState(false)
  const active = view === 'grid'

  return (
    <grid-button className="block" selected={active}>
      <button
        className={`${menuRow(active)} ${over ? 'shadow-[inset_0_0_0_2px_var(--color-focus)]' : ''}`}
        onClick={() => setView('grid')}
        aria-pressed={active}
        data-testid="grid-button"
        title="See sessions and mini apps side by side."
        onDragOver={(e) => {
          if (!gridTakes(e.dataTransfer.types)) return
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false)
          const st = useStore.getState()
          const panel = droppedGridPanel(
            (type) => e.dataTransfer.getData(type),
            new Set(Object.keys(st.sessions)),
            catalogByKey(st.externalApps),
          )
          if (!panel) return
          e.preventDefault()
          void setGridPanels(droppedGridList(panels, panel, null, false))
          setView('grid')
        }}
      >
        <GridIcon />
        <span className="truncate">Grid</span>
      </button>
    </grid-button>
  )
}
