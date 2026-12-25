import { Fragment, memo, type Dispatch, type SetStateAction } from 'react'
import type { SessionSummary } from '@cc/core'
import { childrenGroupKey } from '../../../store/foldGroups.js'
import { useStore } from '../../../store/store.js'
import { useProjectMachine } from '../../../store/selectors.js'
import { MachineBadge, MachineBadgePlaceholder, useBadgePlace } from '../../machines/MachineTag.jsx'
import { DotsIcon } from '../../../components/icons.jsx'
import { IconButton } from '../../../components/IconButton.jsx'
import { Fold } from '../../../components/Fold.jsx'
import { MAX_LEVEL, ROW_CONTENT, rowButton, rowMenuSpot, type RowLevel } from '../layout.js'
import { GroupToggle } from './GroupToggle.jsx'
import { StarMark } from '../marks/StarMark.jsx'
import { ReplacingMark } from '../marks/ReplacingMark.jsx'
import { foldKeys } from './groupFold.js'
import { SessionRow } from './SessionRow.jsx'
import { SessionNameInput } from './SessionNameInput.jsx'
import { SessionMenu } from '../menus/SessionMenu.jsx'
import { SessionMark, SessionMarkName } from './SessionChildRow.jsx'
import { holdsSession, treeRows, type TreeRow } from '../tree.js'

export const SessionListRow = memo(SessionListRowView, sameRow)

type Props = Parameters<typeof SessionListRowView>[0]

export function SessionListRows({ sessions, ...rowProps }: Omit<Props, 'row' | 'hidesScreen'> & { sessions: SessionSummary[] }) {
  const foldedGroups = useStore((s) => s.prefs.foldedGroups)
  return <SessionBranches rows={treeRows(sessions, (id) => foldedGroups.includes(childrenGroupKey(id)))} {...rowProps} />
}

function SessionBranches({ rows, ...rowProps }: Omit<Props, 'row' | 'hidesScreen'> & { rows: TreeRow[] }) {
  const ready = useStore((s) => s.workspaceReady)
  return (
    <>
      {rows.map((row) => (
        <Fragment key={row.s.id}>
          <SessionListRow row={row} hidesScreen={row.folded && holdsSession(row.below, rowProps.focusedSessionId)} {...rowProps} />
          {row.below.length > 0 && (
            <li>
              <Fold open={!row.folded} quick instant={!ready} testId={`children-of-${row.s.id}`}>
                <ul>
                  <SessionBranches rows={row.below} {...rowProps} />
                </ul>
              </Fold>
            </li>
          )}
        </Fragment>
      ))}
    </>
  )
}

function sameRow(a: Props, b: Props): boolean {
  for (const k in a) if (k !== 'row' && !Object.is(Reflect.get(a, k), Reflect.get(b, k))) return false
  for (const k in b) if (!(k in a)) return false
  const x = a.row
  const y = b.row
  if (x.s !== y.s || x.nested !== y.nested || x.depth !== y.depth || x.parentId !== y.parentId || x.folded !== y.folded) return false
  return x.below.length === y.below.length && x.below.every((child, i) => child.s === y.below[i]?.s)
}

function SessionListRowView({
  row: { s, nested, depth, parentId, below, folded: childrenFolded },
  hidesScreen = false,
  projectId,
  inApp = false,
  onReorder,
  focusedSessionId,
  renaming,
  setRenaming,
  sessionMenu,
  setSessionMenu,
  setHandingOff,
  setConfirming,
}: {
  row: TreeRow
  hidesScreen?: boolean
  projectId: string
  inApp?: boolean
  onReorder: (rowId: string, draggedId: string, before: boolean) => void
  focusedSessionId: string | null
  renaming: string | null
  setRenaming: (id: string | null) => void
  sessionMenu: { id: string; el: HTMLElement } | null
  setSessionMenu: Dispatch<SetStateAction<{ id: string; el: HTMLElement } | null>>
  setHandingOff: (id: string | null) => void
  setConfirming: (id: string | null) => void
}) {
  const focusSession = useStore((s) => s.focusSession)
  const renameSession = useStore((s) => s.rename)
  const setGroupsFolded = useStore((s) => s.setGroupsFolded)
  const focused = focusedSessionId === s.id
  const groupKey = childrenGroupKey(s.id)
  const blockMachine = useProjectMachine(projectId)
  const elsewhere = s.machine && s.machine !== blockMachine ? s.machine : null
  const badge = useBadgePlace()
  const marked = { s, background: { tasks: s.backgroundTasks, testId: `background-mark-${s.id}` } }
  return (
    <SessionRow
      id={s.id}
      projectId={s.projectId ?? projectId}
      parentId={parentId}
      nested={inApp ? depth + 1 : nested}
      level={Math.min((inApp ? 2 : 1) + depth, MAX_LEVEL) as RowLevel}
      onScreen={focused || hidesScreen || renaming === s.id}
      draggable={renaming !== s.id}
      onPress={() => focusSession(s.id)}
      onReorder={(draggedId, before) => onReorder(s.id, draggedId, before)}
    >
      {renaming === s.id ? (
        <div className={rowButton}>
          <SessionMark {...marked} />
          <SessionNameInput
            id={s.id}
            initial={s.name}
            onDone={(name) => {
              setRenaming(null)
              if (name && name !== s.name) void renameSession(s.id, name)
            }}
          />
        </div>
      ) : (
        <>
          <div className={ROW_CONTENT}>
            <button
              onClick={() => focusSession(s.id)}
              onKeyDown={foldKeys(below.length > 0, childrenFolded, (next) => setGroupsFolded([groupKey], next))}
              onDoubleClick={() => setRenaming(s.id)}
              data-testid={`${inApp ? 'app-session-row' : 'session-row'}-${s.id}`}
              aria-current={focused ? 'page' : undefined}
              className={rowButton}
            >
              <SessionMarkName {...marked} />
              {elsewhere && <MachineBadgePlaceholder ref={badge.ref} machine={elsewhere} />}
              {s.starred && <StarMark testId={`star-mark-${s.id}`} />}
              <ReplacingMark sessionId={s.id} />
              {s.merged && (
                <span
                  className="shrink-0 rounded-md border border-line px-1 text-2xs leading-body text-ink-faint"
                  data-testid={`merged-badge-${s.id}`}
                  title="Branch merged into the trunk — safe to clean up from the delete dialog"
                >
                  merged
                </span>
              )}
              {s.pr && !s.merged && (
                <span
                  className="shrink-0 rounded-md border border-line px-1 text-2xs leading-body text-ink-faint"
                  data-testid={`pr-badge-${s.id}`}
                  title={`Pull request #${s.pr.number} — ${s.pr.state}\n${s.pr.url}`}
                >
                  #{s.pr.number}
                  {s.pr.state === 'closed' ? ' ✕' : ''}
                </span>
              )}
            </button>
            {elsewhere && (
              <MachineBadge
                machine={elsewhere}
                testId={`session-machine-${s.id}`}
                className={`absolute ${badge.at ? '' : 'invisible'}`}
                style={badge.at ? { left: badge.at.left, top: badge.at.top } : undefined}
              />
            )}
          </div>
          {below.length > 0 && (
            <GroupToggle
              folded={childrenFolded}
              label={`${childrenFolded ? 'Show' : 'Hide'} the ${below.length === 1 ? 'session' : `${below.length} sessions`} ${s.name} started`}
              testId={`children-fold-${s.id}`}
              onToggle={() => setGroupsFolded([groupKey], !childrenFolded)}
            />
          )}
          <span
            className={rowMenuSpot(sessionMenu?.id === s.id)}
            data-testid={`session-actions-${s.id}`}
          >
            <IconButton
              label={`Actions for ${s.name}`}
              onClick={(e) => {
                const el = e.currentTarget
                setSessionMenu((cur) => (cur?.id === s.id ? null : { id: s.id, el }))
              }}
              testId={`session-menu-${s.id}`}
            >
              <DotsIcon size={14} />
            </IconButton>
          </span>
          <SessionMenu
            open={sessionMenu?.id === s.id}
            session={s}
            anchorEl={sessionMenu?.id === s.id ? sessionMenu.el : null}
            onClose={() => setSessionMenu(null)}
            onRename={() => setRenaming(s.id)}
            onStar={() => void useStore.getState().setStarred(s.id, !s.starred)}
            onHandoff={() => setHandingOff(s.id)}
            onDelete={() => setConfirming(s.id)}
          />
        </>
      )}
    </SessionRow>
  )
}
