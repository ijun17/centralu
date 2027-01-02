import { assistantOnScreen } from '../../store/assistant-sessions.js'
import { useStore } from '../../store/store.js'
import { menuRow } from './layout.js'
import { CrownIcon } from '../../components/icons.jsx'
import { SESSION_MIME } from '../../app/reorder.js'

export function AssistantButton() {
  const open = useStore((s) => s.openAssistant)
  const id = useStore((s) => s.assistantId)
  const active = useStore(assistantOnScreen)

  return (
    <assistant-button className="block" selected={active}>
      <button
        className={menuRow(active)}
        onClick={() => void open()}
        draggable={!!id}
        onDragStart={(e) => {
          if (!id) return
          e.dataTransfer.setData(SESSION_MIME, id)
          e.dataTransfer.effectAllowed = 'move'
        }}
        aria-pressed={active}
        data-testid="assistant-button"
        title={
          id
            ? 'One conversation that directs your sessions. Drag it to Grid to watch it beside other sessions.'
            : 'One conversation that directs your sessions.'
        }
      >
        <CrownIcon />
        <span className="truncate">Assistant</span>
      </button>
    </assistant-button>
  )
}
