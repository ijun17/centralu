import { useMemo, useRef, useState } from 'react'
import { isInTurn, type SessionSummary } from '@cc/core'
import { SidePanel } from '../../app/SidePanel.jsx'
import { screenChanged } from '../../app/useNarrow.js'
import { IconButton } from '../../components/IconButton.jsx'
import { MenuItem, thenClose } from '../../components/Menu.jsx'
import { NameAndNote } from '../../components/NameAndNote.jsx'
import { OverlayScrollbar } from '../../components/OverlayScrollbar.jsx'
import { DotsIcon } from '../../components/icons.jsx'
import { useSelectedSessionId } from '../../store/selectors.js'
import { ASSISTANT_PANEL_DEFAULT, assistantOnScreen, assistantPanelShown, assistantSessions, useStore, type AppState } from '../../store/store.js'
import { ConfirmDelete } from '../sidebar/dialogs/ConfirmDelete.jsx'
import { standing } from '../sidebar/fold.js'
import { ROW_PAD, panelRow, pressBeside, rowButton, rowMenuSpot } from '../sidebar/layout.js'
import { SessionMark } from '../sidebar/marks/SessionMark.jsx'
import { RowMenu, menuAtPointer, type RowMenuAnchor } from '../sidebar/menus/RowMenu.jsx'
import { SESSION_MIME } from '../sidebar/reorder.js'

const pickedOrEmpty = (now: AppState, before: AppState) => screenChanged(now, before) || !assistantPanelShown(now)

export function AssistantSessions() {
  return useStore(assistantOnScreen) ? <SessionsPanel /> : null
}

function SessionsPanel() {
  const sessions = useStore((s) => s.sessions)
  const assistantId = useStore((s) => s.assistantId)
  const { current, earlier } = useMemo(() => assistantSessions({ sessions, assistantId }), [sessions, assistantId])
  const open = useStore((s) => s.assistantPanelOpen)
  const width = useStore((s) => s.assistantPanelWidth)
  const setWidth = useStore((s) => s.setAssistantPanelWidth)
  const deleteSession = useStore((s) => s.deleteSession)
  const listRef = useRef<HTMLDivElement>(null)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const listed = [...current, ...earlier]
  if (listed.length === 0) return null
  const confirming = listed.find((s) => s.id === confirmingId)
  const row = (s: SessionSummary) => <Row key={s.id} s={s} onArchive={() => setConfirmingId(s.id)} />
  return (
    <>
      <SidePanel
        id="assistant-sessions"
        open={open}
        width={width}
        defaultWidth={ASSISTANT_PANEL_DEFAULT}
        onWidth={setWidth}
        leavesOver={pickedOrEmpty}
        header={
          <span className="flex min-w-0 items-baseline gap-2 text-sm text-ink" data-testid="assistant-sessions-heading">
            <span className="truncate">Sessions</span>
            <span className="readout text-ink-faint">{listed.length}</span>
          </span>
        }
      >
        <div className="relative min-h-0 flex-1">
          <div ref={listRef} className="cc-scroll-overlay h-full overflow-y-auto px-1.5 py-2">
            <ul data-testid="assistant-sessions-list">
              {current.map(row)}
              {earlier.length > 0 && (
                <>
                  <li className={`${ROW_PAD} pb-0.5 pt-2.5 text-2xs text-ink-faint first:pt-0`} data-testid="assistant-sessions-earlier">
                    Started by an earlier assistant
                  </li>
                  {earlier.map(row)}
                </>
              )}
            </ul>
          </div>
          <div className="absolute inset-y-0 right-1 w-0">
            <OverlayScrollbar scrollRef={listRef} testId="assistant-sessions-scrollbar" />
          </div>
        </div>
      </SidePanel>
      {confirming && (
        <ConfirmDelete
          sessionId={confirming.id}
          name={confirming.name}
          tool={confirming.tool}
          onCancel={() => setConfirmingId(null)}
          onDone={() => setConfirmingId(null)}
          onConfirm={(deleteWorktree, deleteExternal) => {
            void deleteSession(confirming.id, deleteWorktree, deleteExternal)
            setConfirmingId(null)
          }}
        />
      )}
    </>
  )
}

function Row({ s, onArchive }: { s: SessionSummary; onArchive: () => void }) {
  const interrupt = useStore((st) => st.interrupt)
  const focused = useSelectedSessionId() === s.id
  const [menu, setMenu] = useState<RowMenuAnchor>(null)
  const pick = thenClose(() => setMenu(null))
  const open = () => useStore.getState().focusSession(s.id)
  return (
    <li
      className={`group/row ${panelRow(focused)}`}
      draggable
      onClick={pressBeside(open)}
      onContextMenu={menuAtPointer(setMenu)}
      onDragStart={(e) => {
        e.dataTransfer.setData(SESSION_MIME, s.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
    >
      <button type="button" onClick={open} data-testid={`assistant-session-${s.id}`} aria-current={focused ? 'page' : undefined} className={rowButton}>
        <SessionMark s={s} />
        <NameAndNote anyLength note="end">
          <span>{s.name}</span>
          <span className={`text-2xs ${s.state === 'waiting_approval' ? 'text-ink' : 'text-ink-faint'}`}>{standing(s)}</span>
        </NameAndNote>
      </button>
      <span className={rowMenuSpot(!!menu)}>
        <IconButton
          label={`Actions for ${s.name}`}
          onClick={(e) => {
            const el = e.currentTarget
            setMenu((cur) => (cur ? null : el))
          }}
          testId={`session-menu-${s.id}`}
        >
          <DotsIcon size={14} />
        </IconButton>
      </span>
      <RowMenu open={!!menu} anchorEl={menu} testId={`session-menu-open-${s.id}`} onClose={() => setMenu(null)}>
        {isInTurn(s.state) && <MenuItem label="Stop" onClick={pick(() => void interrupt(s.id))} testId={`stop-session-${s.id}`} />}
        <MenuItem label="Archive session…" onClick={pick(onArchive)} testId={`delete-session-${s.id}`} danger />
      </RowMenu>
    </li>
  )
}
