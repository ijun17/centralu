import { useRef, useState } from 'react'
import { Button } from '../../components/Button.jsx'
import { Menu, MenuItem, thenClose } from '../../components/Menu.jsx'
import { Pill } from '../../components/Pill.jsx'
import { CloseIcon } from '../../components/icons.jsx'
import { usePresence } from '../../components/presence.js'
import type { ExternalCatalogApp } from '../../store/app-catalog.js'
import { projectLabelOf, projectMachineOf } from '../../store/names.js'
import { useStore } from '../../store/store.js'

export function UsedInLine({ app, usedIn }: { app: ExternalCatalogApp & { projectId: string }; usedIn: readonly string[] }) {
  const projects = useStore((s) => s.projects)
  const [adding, setAdding] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const { projectId, appId } = app
  const known = Object.keys(projects).filter((id) => projectMachineOf(projects, id) === (app.info.machine ?? null))
  const others = known.filter((id) => !usedIn.includes(id))
  const write = (next: string[]) => void useStore.getState().setUsedIn(projectId, appId, next)
  const close = () => setAdding(false)
  const then = thenClose(close)
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted"
      title="The add-on can add to what agents read in these projects, and read their sessions. Agents can call its tools from any project while the list is not empty."
      data-testid="external-app-used-in"
    >
      <span>Used in</span>
      {known.map((id) => (
        <ProjectChip key={id} label={projectLabelOf(projects, id)} shown={usedIn.includes(id)} onRemove={() => write(usedIn.filter((p) => p !== id))} testId={`external-app-used-in-${id}`} />
      ))}
      {usedIn.length === 0 && <span className="text-ink-faint">no project</span>}
      {others.length > 0 && (
        <Button ref={trigger} variant="ghost" size="sm" aria-haspopup="menu" aria-expanded={adding} onClick={() => setAdding((v) => !v)} data-testid="external-app-used-in-add">
          Add project
        </Button>
      )}
      <Menu open={adding} onClose={close} anchor={trigger.current} trigger={trigger.current} testId="external-app-used-in-menu" className="max-h-64 w-56 overflow-y-auto">
        {others.map((id) => (
          <MenuItem key={id} label={projectLabelOf(projects, id)} onClick={then(() => write([...usedIn, id]))} testId={`external-app-used-in-add-${id}`} />
        ))}
      </Menu>
    </div>
  )
}

function ProjectChip({ label, shown, onRemove, testId }: { label: string; shown: boolean; onRemove: () => void; testId: string }) {
  const presence = usePresence(shown)
  const [entering, setEntering] = useState(false)
  if (!presence.shown) {
    if (!entering) setEntering(true)
    return null
  }
  return (
    <span
      className={presence.leaving ? 'cc-chip-out pointer-events-none' : entering ? 'cc-chip-in' : 'contents'}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setEntering(false)
      }}
    >
      <Pill size="line" onClick={onRemove} aria-label={`Stop using it in ${label}`} data-testid={testId}>
        {label}
        <CloseIcon size={10} />
      </Pill>
    </span>
  )
}
